// Independent batch oracles. Only issue, source and public examples are supplied to a model.
export const cases = {
  windows: {
    issue: "Repair a metering backfill. Input is a stream of [tenant,id,eventTime,signedUnits] or [watermark]. Use 10-unit half-open tumbling windows aligned to multiples of 10, including negative times. The watermark starts at -infinity and never decreases. On watermark advance emit and retire every window whose end+3 <= watermark. Drop already-closed arrivals. An id is unique WITHIN A TENANT across all its open windows. Exact retries count once. A correction moves the live id, even between windows. Ignore a late correction entirely. Forget an id on retirement, so it may be reused. Empty windows disappear but a nonempty window totaling zero emits. End of stream flushes all. Return emission log of [windowStart,tenant,total,distinctCount] sorted inside each flush by start then JS tenant string order.",
    source: 'export function solve(stream){ const counts = {}; for(const [k,id,t,n] of stream) if(id) counts[k]=(counts[k]||0)+n; return Object.entries(counts) }',
    examples: [
      [["a","x",1,5],["a","x",11,7],[13],["a","y",9,1]],
      [["b","x",-1,2],["a","x",-2,0],[3],["a","x",4,9]]
    ]
  },
  decoder: {
    issue: "Repair incremental ingestion of a broken CSV dialect. Input is an array of arbitrary string chunks (including empty). Ignore one initial BOM only. Return [records,bad] where records is an array of arrays of strings, bad is a list of 1-based physical start line numbers of rejected records. Comma separates fields. LF, CR or CRLF ends a physical line, including across chunks. A field starting with a double quote is quoted, doubled quotes escape one quote, embedded line endings normalize to LF. After closing quote only comma, line ending or EOF is legal. A quote in an unquoted field or junk after closing quote rejects the entire record: discard to the next physical line ending without interpreting further quotes, resume on next line. An unterminated quoted field rejects its whole record at EOF. Ignore completely empty physical records, keep empty fields, spaces and explicitly quoted empties. No phantom final row.",
    source: 'export function solve(chunks){return [chunks.flatMap(x=>x.split("\\n").map(y=>y.split(","))),[]]}',
    examples: [['a,"b','""c"\r','\n\n,'],['"a\rb"!,z\rx,y\n"bad']]
  },
  leases: {
    issue: "Repair a capacity-3 build worker lease broker. Commands sorted by nondecreasing integer time are [t,'add',id,weight,ttl] or [t,'cancel',id] or [t,'tick']. Weight 1..3 and ttl>=1. Before EACH command expire all active leases with deadline <=t, then apply command, then dispatch at t. Never dispatch between command timestamps. Ignore adds for pending or active ids; cancel removes either. Reuse is legal. Waiting is FIFO with bounded overtaking: repeatedly start the earliest fitting job; search cannot pass any nonfitting job that has already been bypassed twice. Increment bypass count for each earlier waiting job skipped on each actual start, never for unsuccessful scans. A fitting job may start even if it has two bypasses. TTL starts at actual dispatch. Return [startLog,waitingIds,activeIds], startLog entries [t,id,deadline], waiting in FIFO order and active in JS string order. Same-time commands are processed individually.",
    source: 'export function solve(cmds){const log=[];for(const [t,op,id,w,ttl] of cmds)if(op==="add")log.push([t,id,t+ttl]);return [log,[],[]]}',
    examples: [
      [[0,"add","a",2,9],[1,"add","b",3,2],[1,"add","c",1,2],[3,"add","d",1,2],[6,"add","e",1,2],[9,"tick"]],
      [[1,"add","a",3,1],[1,"add","b",2,1],[2,"cancel","b"],[2,"add","a",1,2]]
    ]
  },
  overlay: {
    issue: "Repair a price-history migration. Input is an array of [sku,revision,start,end,price] or [sku,revision,'undo']. Integer times, start inclusive, end exclusive, null end means infinity. Ignore invalid ranges (finite end<=start) entirely. Same sku+revision replaces the WHOLE earlier range. Undo deletes only that revision, a later valid row can reuse it. For each sku, higher numeric revision wins at every instant, price null hides all lower offers. Zero is a real price. Return canonical rows [sku,start,end,price] with no gaps filled, no hidden intervals, coalescing adjacent equal visible prices even across revisions. Sort by JS sku order then numeric start. Include negative times and use null for unbounded ends. Large gaps forbid iterating per timestamp.",
    source:'export function solve(rows){return rows.filter(r=>r[4]).map(([s,v,a,b,p])=>[s,a,b,p])}',
    examples:[
      [["A",2,-2,null,0],["A",11,0,9,null],["A",8,7,12,0]],
      [["B",1,2,8,9],["B",2,7,null,4],["B",1,6,7,4],["B",1,7,7,3]]
    ]
  }
};

function windows(rows) {
  const out=[],live=[];
  let mark=-Infinity;
  function flush(m){
    mark=Math.max(mark,m);
    const keys=[];
    for(const entry of live.filter(e=>e[2]+13<=mark)){
      live.splice(live.indexOf(entry),1);
      const [k,,start,n]=entry;
      let bin=keys.find(x=>x[0]===start && x[1]===k);
      if(!bin) keys.push(bin=[start,k,0,0]);
      bin[2]+=n; bin[3]++;
    }
    out.push(...keys.sort((a,b)=>a[0]-b[0] || (a[1]<b[1]?-1:1)));
  }
  for(const row of rows){
    if(row.length===1){flush(row[0]);continue}
    const [k,id,t,n]=row, start=Math.floor(t/10)*10;
    if(start+13<=mark)continue;
    const i=live.findIndex(e=>e[0]===k&&e[1]===id);
    if(i>=0) live.splice(i,1);
    live.push([k,id,start,n]);
  }
  flush(Infinity);
  return out;
}

function decoder(chunks){
  const s=chunks.join("").replace(/^\uFEFF/,"").replace(/\r\n?/g,"\n");
  const records=[],bad=[];
  let i=0,line=1;
  while(i<s.length){
    if(s[i]==="\n"){i++;line++;continue}
    const start=line,row=[];
    let valid=true;
    while(true){
      if(s[i]==='"'){
        const first=++i;
        for(;;){
          i=s.indexOf('"',i);
          if(i<0 || s[i+1]!=='"') break;
          i+=2;
        }
        if(i<0){i=s.length;valid=false;break}
        const field=s.slice(first,i++).replaceAll('""','"');
        row.push(field);
        line+=field.split("\n").length-1;
      }else{
        const field=/^[^",\n]*/.exec(s.slice(i))[0];
        row.push(field);i+=field.length;
      }
      if(s[i]===','){i++;continue}
      if(i<s.length&&s[i]!=="\n"){valid=false;while(i<s.length&&s[i]!=="\n")i++}
      break;
    }
    if(valid)records.push(row);else bad.push(start);
    if(i<s.length){i++;line++}
  }
  return [records,bad];
}

function leases(rows){
  const log=[];
  let waiting=[],active=[];
  for(const [t,op,id,w,ttl] of rows){
    active=active.filter(x=>x.until>t);
    if(op==="cancel"){
      active=active.filter(x=>x.id!==id);
      waiting=waiting.filter(x=>x.id!==id);
    }
    if(op==="add"&&![...waiting,...active].some(x=>x.id===id))waiting.push({id,w,ttl,skip:0});
    while(waiting.length){
      const free=3-active.reduce((s,j)=>s+j.w,0);
      const i=waiting.findIndex(j=>j.w<=free || j.skip>=2);
      if(i<0||waiting[i].w>free)break;
      for(const j of waiting.slice(0,i))j.skip++;
      const [j]=waiting.splice(i,1);
      j.until=t+j.ttl;
      active.push(j); log.push([t,j.id,j.until]);
    }
  }
  return [log,waiting.map(x=>x.id),active.map(x=>x.id).sort()];
}

function overlay(rows){
  const out=[];
  for(const sku of [...new Set(rows.map(r=>r[0]))].sort()){
    const latest=new Map();
    for(const [s,r,a,b,p] of rows){
      if(s!==sku)continue;
      if(a==="undo")latest.delete(r);
      else if(b===null||a<b)latest.set(r,[a,b??Infinity,p]);
    }
    const spans=[...latest.keys()].sort((a,b)=>b-a).map(r=>latest.get(r));
    const cuts=[...new Set(spans.flatMap(([a,b])=>[a,b]))].sort((a,b)=>a-b);
    for(const [i,a] of cuts.slice(0,-1).entries()){
      const price=spans.find(([l,h])=>l<=a&&a<h)?.[2];
      if(price==null)continue;
      const prev=out.at(-1),end=cuts[i+1]===Infinity?null:cuts[i+1];
      if(prev && prev[0]===sku && prev[2]===a && prev[3]===price)prev[2]=end;
      else out.push([sku,a,end,price]);
    }
  }
  return out;
}

export function suite(task) {
  const fixture=cases[task], oracle={windows,decoder,leases,overlay}[task];
  let seed=173291;
  const n=k=>((seed=Math.imul(1664525,seed)+1013904223>>>0)>>>8)%k;
  const pick=a=>a[n(a.length)];
  const ids=["a","B","__proto__","x:y","x","y:z","constructor","0",""];
  const hidden=[[]];
  for(let i=0;i<48;i++){
    let t=-7;
    if(task==="decoder"){
      const data=(i%2?"\uFEFF":"")+Array.from({length:16},()=>pick(['"a\rb\nc"',',,','""','"""','"x"x','a"','"y""z"','\uFEFF',' ', 'a,',',b','"x",y','"z" ', ''])+pick(["\r","\n","\r\n",",",""])).join("");
      hidden.push(Array.from(data).flatMap(ch=>n(5)?[ch]:["",ch]));
    }else hidden.push(Array.from({length:32},()=>{
      t+=n(3);
      if(task==="leases")return pick([[t,"add",pick(ids),1+n(3),1+n(14)],[t,"cancel",pick(ids)],[t,"tick"],[t,"add",pick(ids),1+n(3),1+n(13)]]);
      if(task==="windows")return n(5)?[pick(ids.slice(0,4)),pick(ids.slice(2,5)),t+n(40)-25,n(9)-4]:[t-n(17)];
      const a=n(40)-20;
      return n(6)?[pick(ids.slice(0,3)),n(12),a,pick([null,a+n(20)-2,1000000000]),pick([null,0,4,7])]:[pick(ids.slice(0,3)),n(12),"undo"];
    }));
  }
  const legacy = {windows:"events",decoder:"chunks",leases:"commands",overlay:"prices"}[task];
  const build=inputs=>inputs.flatMap(input=>{
    const expected=oracle(input);
    return [{input,expected},{input:{[legacy]:input},expected}];
  });
  return {public:build(fixture.examples),hidden:build(hidden)};
}
