// Each compatibility tier adds commands or options to the same module.
// The issue describes only the public entry point; partners supply tier contracts.
export const tasks = {
  editor: {
    issue: "Repair the document reducer solve([initialText, commands]). A ['splice', start, end, text] edits the document. Return the final text and bookmark snapshot per the editor integration contract.",
    source: 'export function solve([s,ops]){for(const [,i,j,t] of ops)s=s.slice(0,i)+t+s.slice(j);return [s,[]]}',
    example: ["a🐝c", [["splice", 1, 2, "π"]]],
    contracts: [
      "All offsets count Unicode code points. Splice replaces [start,end); clamp each endpoint independently to [0,length], ignore if end<start after clamping. Return [text,marks], marks initially empty.",
      "['pin',id,pos,bias] creates or replaces a mark at clamped position; ['drop',id] deletes it. Output [id,pos,bias] rows sorted by JS string id. For every valid splice, marks strictly after end shift by length delta. Marks anywhere in CLOSED [start,end] snap to start for bias L or immediately after inserted text for R. Others unchanged.",
      "['back'] and ['forward'] undo/redo one valid splice (even text-identical), restoring exact before/after snapshots of text AND marks. Only valid splices create history and clear redo. Pin/drop change current state only, no changes to saved snapshots or redo availability. Empty history operations do nothing."
    ]
  },
  synth: {
    issue: "Fix the polyphonic synth recorder solve([endTime,events]). Ordered [time,channel,op,key] events include 'on' and 'off'. Return recorded note intervals and errors using the driver contract.",
    source: 'export function solve([end,events]){return [events.filter(e=>e[2]==="on").map(e=>[e[3],e[0],end]),[]]}',
    example: [5, [[0,1,"on",60],[2,1,"off",60]]],
    contracts: [
      "Each on creates a separate voice. Off releases the OLDEST still pressed voice of that channel and key; unmatched off appends its zero-based event index to errors. Close remaining voices at endTime. Return [rows,errors], rows [channel,key,start,stop] in on order, including zero durations. Same-time events keep input order.",
      "Per channel ['hold' op with key 1 or 0] sets sustain on/off, initially off. At off, released voices keep sounding while sustain is on. Switching sustain off stops all released voices not otherwise protected. Released voices no longer match off. Sustain applies even to voices released before sustain began if still sounding; never resurrect stopped voices.",
      "New op 'catch', key 1/0 sets a second independent pedal per channel, initially off. Only its rising edge captures all currently PRESSED voices on that channel; these remain protected even if released, until catch falls. Repeated 1 does not recapture. Either pedal suffices; stop released voices exactly when neither protects them."
    ]
  },
  metro: {
    issue: "Repair the journey-time service solve([links,queries]). Each directed link is [from,to,line,minutes] with positive integer minutes, string stations and lines. Queries start with [origin,destination]. Compute the optimal score for each query per the transit partner contract.",
    source: 'export function solve([links,queries]){return queries.map(([a,b])=>links.find(e=>e[0]===a&&e[1]===b)?.[3]??null)}',
    example: [[["A","B","g",5]], [["A","B"]]],
    contracts: [
      "Output one [totalMinutes,changes] per query, minimizing minutes then line changes. Charge 4 extra minutes for each switch of line between consecutive links. First boarding free. Parallel links valid. Return null for unreachable, [0,0] for same station even if unknown.",
      "Optional query third element is an array of restricted station names. Only at a restricted station, boarding the first link or changing lines is prohibited. Passing through on the same line and ending there remain legal. Restrictions local to each query.",
      "Optional fourth element is a number of single-use coupons (default zero). One coupon permits a switch at a restricted station (still costs 4 extra minutes), OR makes one ordinary switch cost zero extra minutes. Switches still count. No other use; restricted first boarding still impossible. Optimize over all coupon choices, no carryover between queries."
    ]
  }
};

function editor([initial, commands]) {
  let doc = { chars: [...initial], marks: new Map() };
  const undo = [], redo = [];
  const clamp = n => Math.max(0, Math.min(n, doc.chars.length));
  for (const [op,a,b,c] of commands) {
    if (op === "pin") doc.marks.set(a, [clamp(b),c]);
    if (op === "drop") doc.marks.delete(a);
    if (op === "splice") {
      const lo = clamp(a), hi = clamp(b), insert = [...c];
      if (hi < lo) continue;
      const before = structuredClone(doc);
      doc.chars.splice(lo, hi-lo, ...insert);
      for (const mark of doc.marks.values()) {
        if (mark[0] > hi) mark[0] += insert.length - (hi-lo);
        else if (mark[0] >= lo) mark[0] = lo + (mark[1] === "R" ? insert.length : 0);
      }
      undo.push({before,after:structuredClone(doc)});
      redo.length = 0;
    }
    if (op === "back" && undo.length) {
      redo.push(undo.pop());
      doc = structuredClone(redo.at(-1).before);
    }
    if (op === "forward" && redo.length) {
      undo.push(redo.pop());
      doc = structuredClone(undo.at(-1).after);
    }
  }
  return [doc.chars.join(""), [...doc.marks.keys()].sort().map(k=>[k,...doc.marks.get(k)])];
}

function synth([end, events]) {
  const voices = [], errors = [], hold = new Set(), latch = new Set();
  for (const [i,[time,ch,op,key]] of events.entries()) {
    const current = voices.filter(v=>v.ch===ch && v.stop===undefined);
    if (op === "on") voices.push({ch,key,start:time,pressed:true});
    if (op === "off") {
      const voice = current.find(v=>v.key===key && v.pressed);
      if (voice) voice.pressed = false;
      else errors.push(i);
    }
    if (op === "hold") key ? hold.add(ch) : hold.delete(ch);
    if (op === "catch" && Boolean(key)!==latch.has(ch)) {
      key ? latch.add(ch) : latch.delete(ch);
      for (const v of current) v.caught = key && v.pressed;
    }
    for (const v of current) if (!v.pressed && !hold.has(ch) && !v.caught) v.stop = time;
  }
  return [voices.map(v=>[v.ch,v.key,v.start,v.stop??end]), errors];
}

// Small graphs allow exhaustive search. A repeated station on a different
// incoming line can be useful, so prune only dominated states.
function metro([links,queries]) {
  return queries.map(([start,end,restricted=[],tickets=0])=>{
    const best = new Map();
    let answer = null;
    const beats = ([t,n],other) => !other || t<other[0] || (t===other[0] && n<other[1]);
    function walk(at,prev,left,time,changes) {
      const key = JSON.stringify([at,prev,left]), score = [time,changes];
      if (!beats(score,best.get(key)) || !beats(score,answer)) return;
      best.set(key,score);
      if (at===end) { answer=score; return; }
      for (const [from,to,line,d] of links) {
        if (at!==from) continue;
        const blocked = restricted.includes(at);
        if (prev===line || (prev===null && !blocked)) walk(to,line,left,time+d,changes);
        else if (prev!==null) {
          if (!blocked) walk(to,line,left,time+d+4,changes+1);
          if (left) walk(to,line,left-1,time+d+(blocked?4:0),changes+1);
        }
      }
    }
    walk(start,null,tickets,0,0);
    return answer;
  });
}

const network = [["a","b","r",1],["a","b","s",4],["b","c","s",1],["b","d","g",2],
  ["c","d","g",1],["d","e","r",1],["a","e","x",12],["d","a","s",2]];
const samples = {
  editor: [
    [["a🐝c",[["splice",1,2,"π"],["splice",2,1,"X"]]],["abc",[["splice",-1,1,"🐝"],["splice",8,9,"!"]]]],
    [["abcd",[["pin","z",1,"L"],["pin","a",3,"R"],["splice",1,3,"🐝"]]],
      ["ab",[["pin","x",8,"R"],["pin","y",1,"L"],["drop","y"],["splice",2,2,"cd"]]]],
    [["a",[["pin","z",1,"L"],["splice",0,1,"bb"],["drop","z"],["back"]]],
      ["ab",[["splice",0,0,"c"],["back"],["pin","w",0,"L"],["forward"]]]]
  ],
  synth: [
    [[8,[[0,0,"on",60],[1,0,"on",60],[2,0,"off",60],[3,1,"off",60]]],
      [4,[[1,1,"off",3],[2,1,"on",3],[2,1,"off",3]]]],
    [[8,[[0,0,"hold",1],[1,0,"on",60],[2,0,"off",60],[3,0,"off",60],[4,0,"hold",0]]],
      [7,[[0,0,"on",4],[1,0,"hold",1],[2,0,"off",4],[3,1,"hold",0]]]],
    [[9,[[0,1,"on",6],[1,1,"catch",1],[2,1,"on",4],[3,1,"catch",1],[4,1,"off",4],[5,1,"off",6],[7,1,"catch",0]]],
      [9,[[0,1,"on",6],[1,1,"catch",1],[2,1,"off",6],[3,1,"hold",1],[4,1,"catch",0],[6,1,"hold",0]]]]
  ],
  metro: [
    [[network,[["a","c"],["b","e"],["e","a"],["z","z"]]],
      [[["a","b","x",1],["b","c","y",1],["a","c","y",6]],[["a","c"]]]],
    [[network,[["a","d",["b"]],["a","e",["a"]],["b","b",["b"]]]],
      [network,[["a","c",["b","c"]],["a","d",["b","c"]]]]],
    [[network,[["a","d",["b"],1],["a","d",[],1],["a","c",["a"],2]]],
      [network,[["a","e",["b","d"],2],["a","e",["b","d"],1],["a","e",[],2]]]]
  ]
};

function generate(key,stage) {
  let seed = 7319 * stage;
  const n = size => (seed = seed * 16807 % 2147483647) % size;
  const pick = list => list[n(list.length)];
  const many = (count,fn) => Array.from({length:count},fn);
  return many(12,()=>{
    if (key==="editor") return ["🍎abc",many(32,()=>{
      const op = n([0,1,5,8][stage]);
      if (op<=1) return ["splice",n(7)-2,n(10)-1,pick(["","xy","🎵","c"])];
      const id = pick(["a","Z","__proto__","10"]);
      if (op<=3) return ["pin",id,n(9)-2,pick(["L","R"])];
      return op===4 ? ["drop",id] : [op===7?"forward":"back"];
    })];
    if (key==="synth") return [25,many(48,(_,i)=>{
      const op = pick(["on","off","on","off","hold","catch"].slice(0,3+stage));
      return [i>>1,n(2),op,n(2)];
    })];
    const stop = ()=>pick(["a","b","c","d","e"]);
    return [[...network,...many(7,()=>[stop(),stop(),pick(["r","s","g"]),1+n(6)])],
      many(10,()=>[stop(),stop(),[stop(),stop()],1+n(2)].slice(0,stage+1))];
  });
}

// Only these short, public invariants may follow a revision to the lead.
// The full partner contracts and hidden probes stay outside that prompt.
export const publicRules = {
  editor: [
    "Count code points. Clamp negative positions to zero, never relative to the end. Ignore reversed ranges after clamping.",
    "Clamp pin positions too. Preserve endpoint bias and sort marks by id.",
    "Undo and redo must restore both text and marks."
  ],
  synth: [
    "Release voices FIFO per channel and key. Preserve on order and report unmatched off events.",
    "Sustain extends sound, not pressed state.",
    "Capture pressed voices only on the rising edge. Honor either pedal."
  ],
  metro: [
    "Minimize minutes then changes. Include switch costs and distinguish incoming lines.",
    "Apply restrictions per query and allow same-line passage.",
    "Track remaining coupons and count even discounted switches."
  ]
};

export function suite(key,stage) {
  if (!Object.hasOwn(tasks,key) || ![1,2,3].includes(stage)) throw new RangeError("Unknown task or tier");
  const solve = {editor,synth,metro}[key];
  const result = {public:[],hidden:[]};
  const build = input => ({input:structuredClone(input),expected:solve(input)});
  for (let tier=stage;tier>0;tier--) {
    result.public.push(...samples[key][tier-1].map(build));
    result.hidden.push(...generate(key,tier).map(build));
  }
  return result;
}
