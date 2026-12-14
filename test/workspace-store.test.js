import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { WorkspaceStore } from "../src/workspace-store.js";

test("workspace capture ignores unrelated ancestor repository exclusions", (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-store-parent-"));
  const workspace = path.join(parent, "ignored", "project");
  const storeRoot = path.join(workspace, ".bantam", "store");
  const materialized = path.join(parent, "materialized");
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));

  execFileSync("git", ["init", "--quiet", parent]);
  fs.writeFileSync(path.join(parent, ".gitignore"), "ignored/\n");
  fs.mkdirSync(path.join(workspace, "src"), { recursive: true });
  fs.writeFileSync(path.join(workspace, "package.json"), '{"type":"module"}\n');
  fs.writeFileSync(path.join(workspace, "src", "index.js"), "export const value = 1;\n");

  const store = new WorkspaceStore(storeRoot);
  const captured = store.capture(workspace, {
    excludePaths: [path.join(workspace, ".bantam")],
  });
  assert.equal(captured.files, 2);

  store.materialize(captured.commit, materialized);
  assert.equal(
    fs.readFileSync(path.join(materialized, "src", "index.js"), "utf8"),
    "export const value = 1;\n",
  );
  assert.equal(fs.existsSync(path.join(materialized, ".bantam")), false);
});

test("snapshot batches preserve binary content, unusual names, modes and links across boundaries", t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-batch-"));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const workspace = path.join(tmp,"source");
  const target = path.join(tmp,"target");
  fs.mkdirSync(workspace);
  const store = new WorkspaceStore(path.join(tmp,"archive"));
  const empty = store.capture(workspace);
  assert.equal(empty.files,0);
  const unusual = ["--file", "a\nfile", "b\tfile", " d e ", "🍄.txt", "quote'file", "colon:abc", "📍\n%"];
  const names = [...unusual,...Array.from({length:535},(_,n)=>"file"+n)];
  const expected = new Map();
  for (const [i,name] of names.entries()) {
    const data = i%7===0 ? Buffer.alloc(0) : Buffer.from([0,255,10,13,10,i%256,0]);
    const mode = i%2===0 ? 0o755 : 0o644;
    const file = path.join(workspace,name);
    fs.writeFileSync(file,data);
    fs.chmodSync(file,mode);
    expected.set(name,{data,mode});
  }
  fs.writeFileSync(path.join(workspace,".gitattributes"),"* text eol=lf\n");
  fs.symlinkSync("missing",path.join(workspace,"dangling"));
  fs.symlinkSync("../other",path.join(workspace,"link"));
  fs.writeFileSync(path.join(tmp,"other"),"do not follow");
  const base = store.capture(workspace,{parent:empty.commit});
  assert.equal(base.files,names.length+3);
  store.materialize(base.commit,target);
  for (const [name,{data,mode}] of expected) {
    const file = path.join(target,name);
    assert.deepEqual(fs.readFileSync(file),data);
    assert.equal(fs.lstatSync(file).mode & 0o777,mode);
  }
  assert.equal(fs.readlinkSync(path.join(target,"dangling")),"missing");
  assert.equal(fs.readlinkSync(path.join(target,"link")),"../other");
  assert.equal(store.treeForWorkspace(target,{baselineCommit:base.commit}).tree,base.tree);
  fs.writeFileSync(path.join(target,"file2"),"change");
  fs.unlinkSync(path.join(target,"file7"));
  const changed=store.capture(target,{parent:base.commit});
  assert.deepEqual(store.changedPaths(base.tree,changed.tree),["file2","file7"]);
});

test("a tracked directory replaced by a link never imports bytes via stale index entries",t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),"bantam-replaced-"));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const work=path.join(temp,'work'), outside=path.join(temp,'outside');
  const sub=path.join(work,'lib');
  const store=new WorkspaceStore(path.join(temp,'store'));
  fs.mkdirSync(sub,{recursive:true});
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(sub,'before.mjs'),'old');
  const base=store.capture(work);
  fs.writeFileSync(path.join(outside,'before.mjs'),'outside contents must not be captured');
  fs.rmSync(sub,{recursive:true});
  fs.symlinkSync(outside,sub);
  const after=store.capture(work,{parent:base.commit});
  const next=path.join(temp,'next');
  store.materialize(after.commit,next);
  assert.equal(fs.readlinkSync(path.join(next,'lib')),outside);
  assert.equal(after.files,1);
  const oid=execFileSync('git',['hash-object',path.join(outside,'before.mjs')],{encoding:'utf8'}).trim();
  assert.throws(()=>execFileSync('git',['--git-dir='+store.gitDir,'cat-file','-e',oid],{stdio:'ignore'}));
});
