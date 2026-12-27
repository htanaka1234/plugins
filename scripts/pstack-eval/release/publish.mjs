// This runs from the trusted base checkout. Never execute candidate code here.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const command=(name,...args)=>execFileSync(name,args,{encoding:"utf8",maxBuffer:16*1024*1024}).trim();
const git=(...args)=>command("git",...args);
const gh=(...args)=>command("gh",...args);
const hash=file=>createHash("sha256").update(readFileSync(file)).digest("hex");
const state="adapters/cli/release.json";
const lock="adapters/codex/upstream.lock.json";

export function allowed(path,dependencies) {
  return [state,lock,"adapters/codex/docs/capability-matrix.json"].includes(path) ||
    ["pstack","harness/pstack",...dependencies].some(dir=>path===dir || path.startsWith(dir+"/"));
}

export function validateCandidate(base,head,version,upstream) {
  for(const id of [base,head,upstream])assert.match(id,/^[a-f0-9]{40}$/);
  assert.match(version,/^\d+\.\d+\.\d+$/);
  assert.equal(git("rev-parse","HEAD"),base);
  git("fetch","--no-tags","dist/sync/source.bundle","HEAD");
  assert.equal(git("rev-parse","FETCH_HEAD"),head);
  assert.equal(git("show","-s","--format=%P",head),base);
  const original=JSON.parse(readFileSync(lock));
  const deps=Object.keys(original.packages["cursor-team-kit"].inputs);
  const changed=git("diff","--no-renames","--name-only","-z",base,head).split("\0").filter(Boolean);
  for(const path of changed)assert.ok(allowed(path,deps),"Unexpected sync path: "+path);
  assert.ok(changed.includes(state)&&changed.includes(lock)&&changed.some(p=>p.startsWith("pstack/")));
  const release=JSON.parse(git("show",head+":"+state));
  assert.equal(release.version,version);
  assert.equal(release.upstream,upstream);
  assert.equal(JSON.parse(git("show",head+":"+lock)).commit,upstream);
  const archive="dist/sync/pstack.tar.gz";
  const manifest=JSON.parse(command("tar","-xOf",archive,"manifest.json"));
  assert.equal(manifest.commit,head);
  assert.equal(manifest.preview,false);
  assert.equal(manifest.variants,undefined);
  assert.equal(manifest.versions.codex,version);
  const digest=hash(archive);
  assert.equal(readFileSync(archive+".sha256","utf8"),digest+"  pstack.tar.gz\n");
  return digest;
}

export function pushRefs(head,tag,remoteName="origin") {
  const refs=git("ls-remote",remoteName,"refs/heads/main","refs/tags/"+tag);
  const remote=refs.split("\n").find(s=>s.endsWith("\trefs/heads/main"))?.split("\t")[0];
  const existing=refs.split("\n").find(s=>s.endsWith("\trefs/tags/"+tag))?.split("\t")[0];
  if(existing){
    assert.equal(existing,head,"Tag already belongs to another commit");
    assert.equal(remote,head,"A newer main exists. Inspect the pending release.");
    return;
  }
  assert.equal(remote,git("rev-parse","HEAD"),"main advanced during verification");
  git("push","--atomic",remoteName,head+":refs/heads/main",head+":refs/tags/"+tag);
}

function publish(head,version,upstream,digest) {
  const repo=process.env.GITHUB_REPOSITORY;
  assert.equal(repo,"htanaka1234/plugins");
  assert.equal(process.env.GITHUB_REF,"refs/heads/main");
  const tag="pstack-v"+version;
  const url="https://github.com/"+repo;
  const archive="dist/sync/pstack.tar.gz";
  const assets=[archive,archive+".sha256"];
  const view=()=>JSON.parse(gh("release","view",tag,"--json","assets,isDraft,isPrerelease,tagName"));
  const verify=r=>{
    assert.equal(r.tagName,tag);
    assert.equal(r.isPrerelease,false);
    for(const file of assets){
      const a=r.assets.find(a=>a.name===file.split("/").at(-1));
      assert.equal(a?.state,"uploaded");
      assert.equal(a.digest,"sha256:"+hash(file));
    }
  };
  const notes=[
    "Standalone plugins for Codex, Claude Code and Antigravity. Conditional P0 is the default repair policy.",
    "## Platform availability",
    "Windows and Linux are available now. Wait for the macOS archive while the Apple Silicon Keychain check runs.",
    "Download **pstack.tar.gz** and **pstack.tar.gz.sha256** from Assets. Verify the checksum before extracting into a new directory.",
    "SHA-256: "+digest,
    "Use Node.js 22 or later. Run `node install.mjs --host codex,claude-code,antigravity` with the hosts you use.",
    "[Install, launch and update]("+url+"/blob/"+tag+"/README.md) · [Upstream source](https://github.com/cursor/plugins/tree/"+upstream+"/pstack)"
  ];
  writeFileSync("dist/notes.md",notes.join("\n\n")+"\n");
  pushRefs(head,tag);
  const releases=JSON.parse(gh("release","list","--limit","100","--json","tagName,isDraft"));
  const current=releases.find(r=>r.tagName===tag);
  if(!current)gh("release","create",tag,"--verify-tag","--draft","--title","pstack "+version,
    "--notes-file","dist/notes.md",...assets);
  else if(current.isDraft)gh("release","upload",tag,...assets,"--clobber");
  const draft=view();
  verify(draft);
  if(draft.isDraft)gh("release","edit",tag,"--draft=false","--latest");
  const final=view();
  verify(final);
  assert.equal(final.isDraft,false);
  console.log(url+"/releases/tag/"+tag);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const {GITHUB_SHA,HEAD_SHA,VERSION,UPSTREAM}=process.env;
  const digest=validateCandidate(GITHUB_SHA,HEAD_SHA,VERSION,UPSTREAM);
  if(process.argv[2]==="publish")publish(HEAD_SHA,VERSION,UPSTREAM,digest);
  else {
    if(process.argv[2]==="rehearse"){
      const remote="dist/rehearsal.git";
      git("init","-q","--bare",remote);
      git("push",remote,"HEAD:refs/heads/main");
      for(let i=0;i<2;i++)pushRefs(HEAD_SHA,"pstack-v"+VERSION,remote);
    }
    console.log("Validated without publishing",VERSION,digest);
  }
}
