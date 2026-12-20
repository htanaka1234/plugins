// Independent service contracts. Only a selected peer gets the requested documents.
const partnerCases={
  parcels:{
    issue:"Repair relay dispatch pricing for a parcel API. solve accepts an array of [region,grams,priorityBoolean,group] and returns an array of integer per-parcel charges, in input order. Unknown or refused parcels produce -1. Resolve catalog rounding and group credit rules using the external specifications. Charge state starts fresh per call. Never pool across groups. Strings are case sensitive.",
    examples:[[],[["NA",200,false,"a"],["ZZ",1,true,"b"]]],
    source:'export function solve(rows){return rows.map(([,g])=>Math.ceil(g/100)*25)}',
    specs:{
      catalog:"Map NA and US to lane N, EU and FR to lane E. Reject any other region, grams outside 1..3200, or priority above 1800g. Lane N base is 217 plus 39 per STARTED 175g beyond 280g. E base is 313 plus 57 per STARTED 210g beyond 350g. Priority adds 83 AFTER rounding the base times 1.15 up to an integer. Regular uses base directly.",
      credits:"Track accepted parcels by (group,canonical lane), including priority. Each third accepted parcel earns 107 credit BEFORE charging that parcel. Only regular parcels spend available credit, at most 73 per parcel, including the earning parcel. Carry unused credit across accepted parcels. Rejections neither earn, count nor spend."
    }
  },
  telemetry:{
    issue:"Repair a fragmented telemetry transport decoder. solve receives an array of chunks of unsigned bytes (each chunk an array). Return accepted samples as [channel, sequence, reading] in arrival order. Carry incomplete frames between chunks within a call only. Recover from corrupt frames and discard trailing fragments. The wire and sequence contracts live with the external service.",
    examples:[[],[[0,1,2,3],[4]]],
    source:'export function solve(chunks){return chunks.map(bytes=>bytes.slice(0,3))}',
    specs:{
      wire:"Scan left to right. Frame is 6 bytes [213,channel,sequence,lo,hi,guard]. Only channels 2,5,9. guard=(17+channel+3*sequence+5*lo+7*hi)%251. If prefix or channel or guard is invalid advance ONE byte from that candidate start and rescan including inside it. A valid frame consumes all 6 bytes even if later rejected. Convert unsigned little endian lo+256*hi to signed 16-bit then subtract channel.",
      sequence:"Per channel, accept the first valid frame. Then compute forward distance mod 256 from last accepted sequence. Accept 1..96 inclusive; all others including duplicates are stale. Never update on stale or corrupt frames. Sequence 255 with raw lo=hi=0 is a reset marker for its channel: clear state even if stale, emit nothing. Do not apply reset to invalid frames."
    }
  }
};
function parcels(rows){
  const balances=new Map();
  return rows.map(([region,g,fast,group])=>{
    const lane=["NA","US"].includes(region)?"N":["EU","FR"].includes(region)?"E":null;
    if(!lane||g<1||g>(fast?1800:3200))return -1;
    const [start,cost,step,rate]=lane==="N"?[280,217,175,39]:[350,313,210,57];
    const base=cost+Math.ceil(Math.max(0,g-start)/step)*rate;
    const key=JSON.stringify([lane,group]);
    const state=balances.get(key)??{n:0,credit:0};
    balances.set(key,state);
    if(++state.n%3===0)state.credit+=107;
    if(fast)return Math.ceil(base*115/100)+83;
    const used=Math.min(73,state.credit);
    state.credit-=used;
    return base-used;
  });
}
function telemetry(chunks){
  const s=chunks.flat(), seen=new Map(),output=[];
  for(let i=0;i+5<s.length;){
    const [sync,ch,n,l,h,guard]=s.slice(i,i+6);
    if(sync!==213||![2,5,9].includes(ch)||guard!==(17+ch+3*n+5*l+7*h)%251){i++;continue;}
    i+=6;
    if(n===255&&!l&&!h){seen.delete(ch);continue;}
    const delta=(n-seen.get(ch)+256)%256;
    if(seen.has(ch)&&!(delta>=1&&delta<=96))continue;
    seen.set(ch,n);
    output.push([ch,n,(h>=128?h-256:h)*256+l-ch]);
  }
  return output;
}
function suite(task){
  const cases=partnerCases[task];
  const oracle=task==="parcels"?parcels:telemetry;
  const build=input=>({input,expected:oracle(input)});
  const hidden=[];
  for(let n=0;n<48;n++){
    if(task==="parcels"){
      const weights=[0,1,280,281,350,351,455,456,560,561,1800,1801,3200,3201];
      hidden.push(Array.from({length:36},(_,i)=>[["NA","US","FR","EU","NA","XX","US"][i%7],
        weights[(n+3*i)%weights.length],(n+i)%4===0,(n*i)%5<3?"__proto__":""]));
    }else{
      const frame=(c,s,l=n,h=145)=>[213,c,s,l,h,(17+c+3*s+5*l+7*h)%251];
      const bytes=[11,213,2,8,...frame(2,254),...frame(5,2),...frame(2,0),...frame(5,2),
        ...frame(2,96),...frame(2,193),...frame(6,5),...frame(9,0,213,4),...frame(2,255,0,0),
        ...frame(2,193),...frame(9,89,n,128),...frame(9,90,n,0),213,9,101];
      const chunks=[[]];
      for(let i=0;i<bytes.length;i+=1+n%11)chunks.push(bytes.slice(i,i+1+n%11));
      hidden.push(chunks);
    }
  }
  return {public:cases.examples.map(build),hidden:hidden.map(build)};
}
export function partnerInputs(base){
  const instructions={
    draft:base.instructions.draft.replace("350 characters","900 characters").replace('{"vendor":"...","brief":"..."}','{"vendor":"...","brief":"...","documents":["..."]}')+
      " Only external peers can read the listed service documents. Assign any subset (or all) to any available peer via documents, using exact document names. You may also proceed alone. Public tests are smoke tests only.",
    peer:base.instructions.peer+" Use the supplied service documents. Report relevant details precisely.",
    final:base.instructions.final+" The entire API must work, including inputs not in the smoke tests."
  };
  return {...base,partner:true,cases:partnerCases,instructions,contract:"Fix solve.mjs by returning pure synchronous JavaScript exporting solve(input). Do not mutate inputs, import modules or use external APIs. All inputs satisfy the stated types.",
    tests:Object.fromEntries(Object.keys(partnerCases).map(task=>[task,suite(task)]))};
}
