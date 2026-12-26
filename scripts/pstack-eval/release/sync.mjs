import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { inventoryFile } from "../../lib/pstack-inventory.mjs";
import { manifestFor, payloadHash, readFiles } from "../../package-pstack.mjs";

const state = "adapters/cli/release.json";
const lock = "adapters/codex/upstream.lock.json";
const matrix = "adapters/codex/docs/capability-matrix.json";
const read = path => JSON.parse(readFileSync(path));
const save = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
const git = (...args) => execFileSync("git", args, {encoding:"utf8", maxBuffer:32*1024*1024}).trim();
const run = (...args) => execFileSync(process.execPath, args, {stdio:"inherit"});
const codexGenerator = "scripts/generate-pstack-codex.mjs";
const generators = ["scripts/generate-pstack-harness-trees.mjs", codexGenerator];

export function nextVersion(current, upstream) {
  const parse = v => {
    assert.match(v,/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
    const parts = v.split(".").map(Number);
    assert.ok(parts.every(n=>Number.isSafeInteger(n+1)));
    return parts;
  };
  const a = parse(current), b = parse(upstream);
  for (let i=0;i<3;i++) {
    if (b[i]>a[i]) return upstream;
    if (b[i]<a[i]) break;
  }
  return [a[0],a[1],a[2]+1].join(".");
}

export function validateTree(entries) {
  const names = new Set();
  for (const line of entries.split("\0").filter(Boolean)) {
    const match = /^100(?:644|755) blob [0-9a-f]{40}\t([a-zA-Z0-9._/-]+)$/.exec(line);
    assert.ok(match, "Unsupported path, symlink or submodule in upstream inputs");
    const path = match[1].toLowerCase();
    assert.ok(!names.has(path) && !path.split("/").some(p=>!p || p.endsWith(".") ||
      [".git",".gitattributes",".gitmodules","node_modules"].includes(p)), "Unsafe or ambiguous path: "+path);
    names.add(path);
  }
}

function updateInventory(revision, paths) {
  const data = read(matrix);
  const tracked = new Set(git("ls-files","-z","--",...paths).split("\0").filter(inventoryFile));
  const existing = new Set(data.groups.flatMap(group=>group.paths));
  // Never assign a reviewed capability classification to new upstream code.
  for (const group of data.groups) {
    group.paths = group.paths.filter(p=>!paths.some(root=>p===root || p.startsWith(root+"/")) || tracked.has(p));
  }
  data.groups = data.groups.filter(g=>g.paths.length);
  const additions = [...tracked].filter(p=>!existing.has(p)).sort();
  for (const bundled of [true,false]) {
    const sources = additions.filter(p=>existsSync("harness/pstack/codex/"+p.replace(/^(?:pstack|cursor-team-kit)\//,""))===bundled);
    if (!sources.length) continue;
    data.groups.push({kind:"upstream",classification:bundled?"Conditional":"Unsupported",bundled,
      reason:"New upstream files have no independent host acceptance result.",
      acceptance:"Verify the affected workflow on the target CLI before claiming parity.",paths:sources});
  }
  data.upstreamCommit = revision;
  save(matrix,data);
}

function inventory(tree) {
  const files = readFiles(tree);
  files.set("install.mjs",execFileSync("git",["show",tree+":adapters/cli/install.mjs"]));
  return payloadHash(manifestFor(tree,files).files);
}

export function sync(base, revision) {
  assert.match(revision,/^[a-f0-9]{40}$/);
  assert.equal(git("rev-parse","HEAD"),base);
  assert.equal(git("status","--porcelain"),"","Use a clean disposable checkout");
  const before = read(state), prior = read(lock);
  assert.equal(prior.commit,before.upstream);
  git("merge-base","--is-ancestor",prior.commit,revision);
  if (git("rev-parse",prior.commit+":pstack")===git("rev-parse",revision+":pstack")) return null;

  const inputs = ["pstack",...Object.keys(prior.packages["cursor-team-kit"].inputs)];
  assert.equal(git("diff","--name-only",prior.commit,base,"--",...inputs),"","Fork edits in upstream sources require review");
  validateTree(git("ls-tree","-rz",revision,"--",...inputs));
  assert.equal(inventory(base),before.payloadHash,"Unreviewed local package drift");
  for(const script of generators) run(script,"--check");
  git("restore","--source="+revision,"--staged","--worktree","--",...inputs);
  const source = read("pstack/plugin.json");
  assert.equal(source.name,"pstack");
  for (const [name,pkg] of Object.entries(prior.packages)) {
    assert.equal(git("rev-parse",prior.commit+":"+pkg.licensePath),git("rev-parse",revision+":"+pkg.licensePath),
      "License change needs review: "+name);
  }
  const version = nextVersion(before.version,source.version);
  const release = {version,upstream:revision,aligned:true};
  save(state,release);
  run(codexGenerator,"--update-codex-lock",revision);
  for (const [name,pkg] of Object.entries(read(lock).packages)) assert.equal(pkg.license,prior.packages[name].license);
  for(const script of generators) run(script);
  updateInventory(revision,inputs);
  git("add","-A","--",lock,matrix,"harness/pstack");
  release.payloadHash = inventory(git("write-tree"));
  save(state,release);
  git("add","--",state);
  for(const script of generators) run(script,"--check");
  git("diff","--exit-code");
  git("commit","-m","Sync pstack "+source.version+" from cursor/plugins@"+revision+" for "+version);
  return version;
}

function rehearse(previous) {
  // Synthetic upstream object only. Never move the checkout's branch or any remote ref.
  const env = {...process.env,GIT_INDEX_FILE:resolve(".git/rehearsal-index")};
  const command = (args,input) => execFileSync("git",args,{env,input,encoding:"utf8"}).trim();
  command(["read-tree",previous]);
  const blob = command(["hash-object","-w","--stdin"],git("show",previous+":pstack/README.md")+"\n\nRelease rehearsal.\n");
  command(["update-index","--add","--cacheinfo","100644,"+blob+",pstack/README.md"]);
  return command(["commit-tree",command(["write-tree"]),"-p",previous,"-m","Synthetic pstack update"]);
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [mode] = process.argv.slice(2);
  assert.ok(["check","rehearse","publish"].includes(mode));
  const base = git("rev-parse","HEAD");
  const upstream = mode==="rehearse" ? rehearse(read(lock).commit) : git("rev-parse","refs/remotes/upstream/main");
  const version = sync(base,upstream);
  if (version) {
    const head = git("rev-parse","HEAD");
    mkdirSync("dist/sync",{recursive:true});
    git("bundle","create","dist/sync/source.bundle","HEAD","^"+base);
    run("scripts/package-pstack.mjs","dist/sync");
    run("scripts/pstack-eval/release/verify.mjs","dist/sync/pstack.tar.gz");
    console.log("Candidate",version,head,upstream);
    if(process.env.GITHUB_OUTPUT)appendFileSync(process.env.GITHUB_OUTPUT,
      "head="+head+"\nversion="+version+"\nupstream="+upstream+"\n");
  } else console.log("No upstream pstack change.");
}
