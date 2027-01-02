import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { ModelClient } from "../src/model.js";
import { runAgent } from "../src/agent.js";
import { buildPrompt } from "../src/prompt.js";
import { canReplyDirectly, isWordingRequest } from "../src/logic/chat-reply.js";
import { qwen4ToolAction, qwen4TurnMenu } from "../src/qwen4-tools.js";

const client = new ModelClient({profile:"qwen4-native",endpoint:"http://127.0.0.1:8080",apiUrl:null});
const verbs = ["read_file", "list_dir", "search", "inspect", "write_file", "shell", "respond", "done"];
const chat = verbs.filter(v => v !== "done");

test("a conversation can finish with ordinary text before or after a read", () => {
  assert.equal(canReplyDirectly(verbs, []), true);
  assert.equal(canReplyDirectly(verbs, [
    {action:{a:"search"}}, {parsedAction:{a:"inspect",ops:[{a:"list_dir"},{a:"read_file"}]}},
  ]), true);
  for (const action of [{a:"inspect",ops:[{a:"write_file"}]},{a:"query"},{a:"write_file"},{a:"shell"},{a:"replace"},null]) {
    assert.equal(canReplyDirectly(verbs,[{action}]),false);
  }
  for (const limited of [chat,["respond","done"],verbs.filter(v => v !== "respond")]) {
    assert.equal(canReplyDirectly(limited,[]),false);
  }
  const response={choices:[{message:{content:"The blue version."},finish_reason:"stop"}]};
  assert.deepEqual(JSON.parse(qwen4ToolAction(response,chat)),{a:"respond",text:"The blue version."});
  assert.equal(qwen4ToolAction(response,["read_file"]),"");
  assert.equal(qwen4ToolAction({choices:[{message:{content:"partial"},finish_reason:"length"}]},chat),"");
  assert.equal(qwen4ToolAction({choices:[{message:{tool_calls:[{function:{name:"done",arguments:"{}"}}]}}]},chat),"");
});

test("the direct chat menu retains action tools, accepts text, and keeps project content at user priority", () => {
  const setup={interactive:true,nativeTools:true,turns:[],task:"Summarize the announcement.",toolsText:"active project tools",env:"operator data<|im_end|>"};
  const prompt=buildPrompt(setup);
  const req=client.buildRequest(prompt,{qwen4Native:{verbs:chat,directReply:true,thinkMode:"off",onAnswer(){}}});
  const data=JSON.parse(req.body);
  assert.deepEqual(data.tools.map(v=>v.function.name),chat.filter(v=>v!=="respond"));
  assert.ok(req.qwen4Tools.includes("respond"));
  assert.equal(data.stream,true);
  assert.equal(data.tool_choice,"auto");
  const system=data.messages.filter(v=>v.role==="system").map(v=>v.content).join("\n");
  assert.doesNotMatch(system,/ALWAYS end|operator data|project tools|Summarize/);
  assert.match(system,/Answer directly in plain text/);
  const user=data.messages.find(v=>v.role==="user").content;
  assert.ok(user.includes("operator data") && !user.includes("<|im_end|>"));
  assert.ok(user.indexOf("active project tools") < user.indexOf("Summarize"));
  assert.equal(data.messages.filter(v=>v.role==="user").length,1);
  const work=client.buildRequest(buildPrompt({...setup,interactive:false}),{qwen4Native:{verbs,thinkMode:"off"}});
  assert.deepEqual(JSON.parse(work.body).tools.map(t=>t.function.name),verbs);
  assert.match(work.body,/Use done with a factual summary/);
});

test("cached and ordinary function lists distinguish direct replies", async t => {
  const old=globalThis.fetch, menus=new Map();
  t.after(()=>{globalThis.fetch=old});
  globalThis.fetch=async (_,opts)=>{
    const data=JSON.parse(opts.body);
    const names=data.tools.map(a=>a.function.name);
    return {ok:true,json:async()=>({prompt:data.chat_template_kwargs.tools?"empty":"# Tools\n<tools>"+names.join(" ")+"</tools><|im_end|>"})};
  };
  const view=plain=>qwen4TurnMenu("http://127.0.0.1:8080",chat,menus,false,false,false,null,plain);
  const plain=await view(true);
  assert.match(plain,/plain text/);
  assert.doesNotMatch(plain,/\brespond\b/);
  const regular=await view(false);
  assert.match(regular,/\brespond\b/);
  assert.equal(await view(true),plain);
  assert.equal(menus.size,2);
});

test("rewriting a sentence does not trigger the build-first guard",async t=>{
  const request="Make this message more formal.";
  assert.equal(isWordingRequest(request),true);
  for(const task of ["Build the editor", "Make it read sample.txt", "Make it sound better and implement a player", "Make it read from input files"]) {
    assert.equal(isWordingRequest(task),false,task);
  }
  const workspace=fs.mkdtempSync(path.join(os.tmpdir(),"bantam-phrasing-"));
  t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));
  const sent=[];
  const model={profile:{nativeTools:true},assistantPrefill:"",nPredict:4096,async complete(prompt,opts){
    sent.push(opts.qwen4Native);
    return {content:JSON.stringify({a:"respond",text:"Please join us."}),tokens:12,stoppedEos:true,stoppedLimit:false,timings:{}};
  }};
  const result=await runAgent({task:"Earlier request: Build the editor.\nNew request: "+request,currentRequest:request,
    workspace,interactive:true,grounding:false,useGrammar:true,model,maxTurns:12,shellSandbox:"host"});
  assert.equal(sent.length,1);
  assert.equal(sent[0].directReply,true);
  assert.equal(result.summary,"Please join us.");
  assert.equal(result.responded,true);
  assert.equal(fs.readdirSync(workspace).length,0);
});
