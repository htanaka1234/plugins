// New synthetic integration contracts. The owner sees the public issue and the peer can inspect the upstream contract.
export const tasks={
  inventory:{
    issue:"Repair the lot allocator used by the warehouse UI. Input is an array of [time, 'put', lot, quantity, expiry], [time,'take',order,quantity], [time,'void',order] or [time,'tick']. Times never decrease. Lot IDs unique, positive integer counts. Return [events,stock]. A take can split lots, void can return allocations. Preserve atomicity. The partner holds the fulfillment rules and exact event format.",
    source:'export function solve(rows){let stock={};for(const [,action,id,n] of rows)if(action==="put")stock[id]=n;return [[],Object.entries(stock)]}',
    contract:"Expire lots at expiry <= time before each command. Ignore expired arrivals. Allocate earliest expiry first, then arrival INDEX, never sort by lot name. A successful take logs [order,[[lot,units],...]] in allocation order. Failure logs [order,null] with no effect, same id can retry. While order active ignore duplicates. Void removes an active order, restores only quantities in unexpired lots (including depleted lots), logs [order,restoredNumber] even if zero. Unknown void ignored. Order IDs reusable after void. Return positive stock as [lot,units] pairs in current allocation order. IDs are arbitrary strings.",
    example:[[0,"put","q",2,5],[1,"take","x",1],[2,"void","x"]]
  },
  spans:{
    issue:"Fix merged-cell viewport clipping for the grid. Input [height,width,hiddenRows,hiddenColumns,merges,viewport]. Coordinates are zero based, rectangles [row,column,height,width] with positive size. Viewport uses coordinates AFTER row/column hiding. Return [rejectedIndices,tiles] for merges only. Partner has overlap policy, frozen split rules and tile schema.",
    source:'export function solve([h,w,hr,hc,merges]){return [[],merges]}',
    contract:"Reject and record zero-based source index of every merge outside original grid or overlapping ANY accepted merge in original coordinates, in source order. Even completely hidden/offscreen accepted merges occupy space. Ignore rejected merges for future overlap. Drop hidden rows and columns, pack survivors starting at 0 and clip to viewport. If nonempty, split clipped rectangle at packed row 2 and packed column 1 (half-open boundaries) even if original anchor hidden. Output each nonempty tile [sourceIndex,absolutePackedRow,absolutePackedColumn,height,width,booleanLabel]. Exactly the top-left visible tile per merge gets true. Sort all tiles by row then column, not source. Hidden lists may be unsorted or repeated.",
    example:[5,5,[0],[3],[[0,0,4,4],[1,0,1,1]],[0,0,4,4]]
  },
  trace:{
    issue:"Repair exclusive wall-clock attribution across nested traces and pauses. Input [end,stream] with chronological entries [time,threadId,action,spanName]. Actions enter, exit, pause, resume. Span names on pause/resume ignored. Close open accounting at end. Return [summary,errors] using the partner's unwind, recursion and pause rules.",
    source:'export function solve([end,stream]){return [stream.map(x=>[x[3],end-x[0]]),[]]}',
    contract:"Threads independent. Before processing each event charge elapsed time ONLY to current top frame unless thread paused. Pause depth nests, unmatched resume logs the zero-based event index. Stack operations still apply during pauses. Enter increments starts even on recursion. Exit closes the nearest matching name including itself and implicitly unwinds all above; count each implicit closure as abandoned, do NOT log it as error. Missing exit logs event index, no stack change. At end charge until end then count all remaining frames as abandoned. Return summary sorted ascending by JS span name across threads with one [name,exclusiveTime,starts,abandoned] for each entered name even when time zero. Errors in stream order. Names arbitrary strings.",
    example:[9,[[0,"x","enter","a"],[1,"x","enter","b"],[3,"x","exit","a"],[5,"x","resume",""]]]
  }
};

function inventory(commands){
  let lots=[];
  const active=new Map(),events=[];
  for(const [time,op,id,n,expiry] of commands){
    lots=lots.filter(l=>l.expiry>time);
    if(op==="put"&&expiry>time){
      lots.push({id,n,expiry});lots.sort((a,b)=>a.expiry-b.expiry);
    }
    if(op==="take"&&!active.has(id)){
      if(lots.reduce((s,l)=>s+l.n,0)<n){events.push([id,null]);continue;}
      let need=n;
      const slices=[];
      for(const lot of lots){
        const used=Math.min(lot.n,need);
        if(used)slices.push([lot.id,used]);
        lot.n-=used;need-=used;
      }
      events.push([id,slices]);active.set(id,slices);
    }
    if(op==="void"&&active.has(id)){
      let restored=0;
      for(const [key,q] of active.get(id)){
        const lot=lots.find(l=>l.id===key);
        if(lot){lot.n+=q;restored+=q;}
      }
      events.push([id,restored]);active.delete(id);
    }
  }
  return [events,lots.filter(l=>l.n).map(l=>[l.id,l.n])];
}
function spans([h,w,hr,hc,merges,[y,x,height,width]]){
  const rejected=[],tiles=[],occupied=new Set();
  function groups(total,hidden,start,size,origin,length,cut){
    const parts=[[],[]];
    let p=0;
    for(let i=0;i<total;i++)if(!hidden.includes(i)){
      if(i>=start&&i<start+size&&p>=origin&&p<origin+length)parts[Number(p>=cut)].push(p);
      p++;
    }
    return parts.filter(a=>a.length);
  }
  merges.forEach(([r,c,a,b],i)=>{
    if(r<0||c<0||r+a>h||c+b>w){rejected.push(i);return;}
    const cells=Array.from({length:a*b},(_,k)=>(r+Math.floor(k/b))*w+c+k%b);
    if(cells.some(k=>occupied.has(k))){rejected.push(i);return;}
    cells.forEach(k=>occupied.add(k));
    let label=true;
    for(const rows of groups(h,hr,r,a,y,height,2))for(const cols of groups(w,hc,c,b,x,width,1)){
      tiles.push([i,rows[0],cols[0],rows.length,cols.length,label]);label=false;
    }
  });
  return [rejected,tiles.sort((a,b)=>a[1]-b[1]||a[2]-b[2])];
}
function trace([end,stream]){
  const threads=new Map(),totals=new Map(),errors=[];
  function tick(t,now){
    if(!t.depth&&t.stack.length)totals.get(t.stack.at(-1))[1]+=now-t.time;
    t.time=now;
  }
  function abandon(t){
    while(t.stack.length)totals.get(t.stack.pop())[3]++;
  }
  stream.forEach(([time,key,op,name],i)=>{
    if(!threads.has(key))threads.set(key,{stack:[],time,depth:0});
    const t=threads.get(key);
    tick(t,time);
    if(op==="pause")t.depth++;
    if(op==="resume")t.depth?t.depth--:errors.push(i);
    if(op==="enter"){
      if(!totals.has(name))totals.set(name,[name,0,0,0]);
      totals.get(name)[2]++;t.stack.push(name);
    }
    if(op==="exit"){
      const j=t.stack.lastIndexOf(name);
      if(j<0)errors.push(i);
      else {const [, ...lost]=t.stack.splice(j);abandon({stack:lost});}
    }
  });
  for(const thread of threads.values()){tick(thread,end);abandon(thread);}
  return [[...totals.keys()].sort().map(k=>totals.get(k)),errors];
}
export function suite(key){
  const oracle={inventory,spans,trace}[key];
  let seed=7321;
  const n=m=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>8)%m;
  const pick=xs=>xs[n(xs.length)];
  const names=["","Z","alpha","__proto__","beta"];
  const generated=Array.from({length:54},()=>{
    if(key==="spans")return [9,8,[n(9),n(9)],[n(8),n(8)],Array.from({length:24},()=>[n(10)-1,n(9)-1,n(5)+1,n(4)+1]),[n(4),n(3),6,6]];
    let t=0;
    if(key==="trace"){
      const events=Array.from({length:56},()=>[t+=n(4),pick(names.slice(0,2)),pick(["enter","enter","enter","exit","exit","pause","resume"]),pick(names)]);
      return [t+3,events];
    }
    return Array.from({length:42},(_,i)=>{
      t+=n(2);
      return pick([[t,"put","lot"+(60-i),1+n(6),t+n(13)],[t,"take",pick(names),1+n(9)],[t,"void",pick(names)],[t,"take",pick(names),1+n(4)]]);
    });
  });
  const fixtures={
    inventory:[[0,"put","z",2,6],[0,"put","a",3,6],[0,"take","v",6],[1,"take","v",4],[2,"void","v"],[3,"take","v",3],[6,"void","v"]],
    spans:[6,6,[1,1],[0],[[3,0,1,4],[0,0,3,4],[0,2,4,1],[0,5,1,1]],[0,0,6,6]],
    trace:[15,[[0,"t","enter","a"],[2,"t","pause",""],[3,"t","pause",""],[4,"t","enter","a"],[6,"t","resume",""],[9,"t","exit","a"],[10,"t","resume",""],[12,"u","enter","a"]]]
  };
  const build=input=>({input,expected:oracle(input)});
  return {public:[tasks[key].example,fixtures[key],...generated.slice(0,4)].map(build),hidden:generated.slice(4).map(build)};
}
