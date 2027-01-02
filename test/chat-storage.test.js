import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chatStorage, prepareChatStorage } from "../src/chat-storage.js";
import { beginChatEvidence } from "../src/chat-evidence.js";
import { listRunArtifacts } from "../src/run-listing.js";
import { listSavedChatRuns } from "../src/chat-resume-picker.js";
import { WebChatStore } from "../src/web-chat-store.js";
import { canonicalWebAnswer } from "../src/web-conversation.js";

test("home storage keeps local conversations outside the project and resolves aliases to one history",async t=>{
  const parent=fs.mkdtempSync(path.join(os.tmpdir(),"bantam-chat-store-"));
  const orig=process.env.BANTAM_CHAT_STORAGE;
  const home=process.env.HOME;
  t.after(()=>{
    if(home===undefined)delete process.env.HOME;else process.env.HOME=home;
    if(orig===undefined)delete process.env.BANTAM_CHAT_STORAGE;else process.env.BANTAM_CHAT_STORAGE=orig;
    fs.rmSync(parent,{recursive:true,force:true});
  });
  const a=path.join(parent,"one","paper"),b=path.join(parent,"two","paper");
  for (const workspace of [a,b])fs.mkdirSync(workspace,{recursive:true});
  process.env.HOME=path.join(parent,"my home");
  process.env.BANTAM_CHAT_STORAGE="home";
  const folder=prepareChatStorage(a);
  assert.ok(folder.startsWith(path.join(process.env.HOME,".bantam","projects")+path.sep));
  assert.notEqual(chatStorage(b),folder);
  assert.equal(chatStorage(a,"project"),path.join(a,".bantam"));
  assert.throws(()=>chatStorage(a,"elsewhere"),/home or project/);
  const link=path.join(parent,"alias");
  fs.symlinkSync(a,link,"dir");
  assert.equal(chatStorage(link),folder);
  const request="Which chapter?",summary="Chapter two.",since=Date.now();
  const run=beginChatEvidence({workspace:a,request,index:0,enabled:true,model:{}});
  run.note({type:"action",action:{a:"respond",text:summary}});
  const saved=run.finalize({done:true,responded:true,summary,turns:[]});
  assert.equal(path.dirname(saved),path.join(folder,"runs"));
  assert.equal(JSON.parse(fs.readFileSync(saved,"utf8")).workspace,a);
  assert.equal(listSavedChatRuns(link)[0].path,saved);
  assert.equal(listRunArtifacts(a)[0].file,saved);
  assert.equal(listRunArtifacts(b).length,0);
  assert.equal((await canonicalWebAnswer(a,request,since)).text,summary);
  assert.equal(await canonicalWebAnswer(b,request,since),null);
  const store=new WebChatStore(a),chat=store.create();
  assert.equal(new WebChatStore(link).read(chat.id).id,chat.id);
  assert.equal(new WebChatStore(b).read(chat.id),null);
  const cli=fileURLToPath(new URL("../bin/bantam.js",import.meta.url));
  const list=(mode)=>spawnSync(process.execPath,[cli,"runs",a,"--chat-storage",mode],
    {encoding:"utf8",cwd:parent,env:{...process.env,BANTAM_GPU_HANDOFF:"off",BANTAM_CHAT_STORAGE:"project"}});
  assert.match(list("home").stdout,/Which chapter/);
  assert.doesNotMatch(list("project").stdout,/Which chapter/);
  assert.notEqual(list("bad").status,0);
  assert.deepEqual(fs.readdirSync(a),[]);
  assert.deepEqual(fs.readdirSync(b),[]);
});

