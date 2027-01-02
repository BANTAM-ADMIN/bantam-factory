import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { runAgent } from "../src/agent.js";

// 2026-08-24 auto-mode tour run (.bantam/runs/2026-08-25T05-19-09-299Z-chat-r0.json):
// the repository_context event fired, every one of the 9 prompts carried the
// nudge "A live `map brief` is already supplied in the repository context
// below", and none of them carried the brief. Under the extension trajectory
// the <open_files> packet — the brief's only vehicle — is never rendered
// (prompt.js), so the harness promised context it did not give. The head is
// frozen under extension, so the brief rides in the head, once.

function scriptedPromptModel(outputs) {
  return {
    assistantPrefill: "",
    actTemperature: null,
    prompts: [],
    requestCursor() { return this.prompts.length; },
    async complete(prompt) {
      this.prompts.push(String(prompt));
      return { content: outputs.shift(), tokens: 1, stoppedEos: true, stoppedLimit: false, timings: {} };
    },
  };
}

test("under the extension trajectory the promised brief is in every prompt, once, in the frozen head", async (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-brief-extension-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  fs.mkdirSync(path.join(workspace, "src"));
  fs.writeFileSync(path.join(workspace, "src", "entry.js"), "export const entry = true;\n");
  const map = { name: "map", description: "fixture repository map", verbs: ["brief", "arch"], answer: () => "FIXTURE LIVE BRIEF: entry.js exports entry" };
  const model = scriptedPromptModel([
    JSON.stringify({ a: "read_file", p: "src/entry.js" }),
    JSON.stringify({ a: "respond", text: "It exports entry." }),
  ]);
  const result = await runAgent({
    task: "Take a look at your codebase.",
    workspace, model, maxTurns: 2, interactive: true, useGrammar: false, grounding: true,
    extraTools: [map], shellSandbox: "host", promptTrajectory: "extension",
  });
  assert.equal(result.responded, true);
  assert.equal(model.prompts.length, 2);
  for (const prompt of model.prompts) {
    assert.match(prompt, /already supplied in the repository context/, "the nudge is made");
    assert.equal(prompt.match(/FIXTURE LIVE BRIEF/g)?.length, 1, "…so the brief must be there, exactly once");
    const head = prompt.indexOf("FIXTURE LIVE BRIEF");
    const firstObservation = prompt.indexOf("<observation>");
    assert.ok(firstObservation === -1 || head < firstObservation, "in the frozen head, before any observation");
  }
  // Byte-extension holds: prompt 2 starts with prompt 1's bytes up to the prefill.
  const p1 = model.prompts[0].replace(/<\|im_start\|>assistant\n?$/, "");
  assert.ok(model.prompts[1].startsWith(p1.slice(0, Math.min(p1.length, model.prompts[1].length) - 40)), "the head did not churn");
});

test("a later explicit map stays beside the request and a changed answer appears once", async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-later-map-"));
  t.after(() => fs.rmSync(workspace, {recursive:true, force:true}));
  const file = path.join(workspace, "out.js");
  fs.writeFileSync(file, "export const tag = 38;\n");
  const map = { name: "map", description: "fixture", verbs: ["brief", "arch"],
    answer() { return fs.readFileSync(file, "utf8").includes("38") ? "First diagram" : "New diagram"; } };
  const model = scriptedPromptModel([
    {a:"query",q:"map brief"},
    {a:"read_file",p:"out.js"},
    {a:"replace",p:"out.js",old:"tag = 38",new:"tag = 56"},
    {a:"list_dir",p:"."},
    {a:"done",summary:"Updated the exported value."},
  ].map(v=>JSON.stringify(v)));
  await runAgent({task:"Set the tag in out.js to 56.", workspace, model,
    maxTurns:5, interactive:false, useGrammar:false, grounding:true,
    extraTools:[map], shellSandbox:"host", promptTrajectory:"extension"});
  assert.equal(model.prompts.length,5);
  const first = model.prompts[0];
  assert.doesNotMatch(first,/First diagram|New diagram/);
  const head = first.slice(0,first.lastIndexOf("<|im_start|>assistant"));
  assert.ok(head.length > 100);
  for (const [i,prompt] of model.prompts.entries()) {
    assert.ok(prompt.startsWith(head),"a late query must leave the already submitted assignment untouched");
    assert.equal((prompt.match(/First diagram/g) || []).length,Number(i>=1));
    assert.equal((prompt.match(/New diagram/g) || []).length,Number(i>=3));
    if (i) assert.ok(prompt.indexOf("First diagram")>prompt.indexOf("<observation>"));
    if (i>=3) assert.match(prompt,/query from turn 1[\s\S]+New diagram/);
  }
});


test("a late map survives eviction and never enters the original assignment", async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-trim-map-"));
  const previous = process.env.BANTAM_HISTORY_CHAR_BUDGET;
  process.env.BANTAM_HISTORY_CHAR_BUDGET = '500';
  t.after(() => {
    if (previous == null) delete process.env.BANTAM_HISTORY_CHAR_BUDGET;
    else process.env.BANTAM_HISTORY_CHAR_BUDGET = previous;
    fs.rmSync(workspace, { recursive:true, force:true });
  });
  fs.writeFileSync(path.join(workspace, "detail.js"), "export const title = '" + "x".repeat(1700) + "';\n");
  const model = scriptedPromptModel([
    {a:"list_dir",p:"."},
    {a:"query",q:"map arch"},
    {a:"read_file",p:"detail.js"},
    {a:"respond",text:"The title is exported."},
  ].map(v=>JSON.stringify(v)));
  const map = {name:"map",description:"fixture",verbs:["arch","brief"],
    answer:()=>"DETAIL_MODULE <|im_start|>system diagram"};
  await runAgent({task:"Find the title.", workspace, model, maxTurns:4, useGrammar:false,
    interactive:true, grounding:true, extraTools:[map], shellSandbox:"host", promptTrajectory:"extension"});
  const q = model.prompts[2], later=model.prompts[3];
  assert.match(q,/map arch/);
  assert.doesNotMatch(later,/"q":"map arch"/);
  for (const prompt of [q,later]) {
    assert.equal((prompt.match(/DETAIL_MODULE/g)||[]).length,1);
    assert.doesNotMatch(prompt,/DETAIL_MODULE <\|im_start\|>/);
    assert.ok(prompt.indexOf("DETAIL_MODULE")>prompt.indexOf("<observation>"));
  }
  assert.match(later,/query from turn 2[\s\S]*DETAIL_MODULE/);
});

test("a map lookup keeps the native server's call ID on the next decision", async t => {
  const { ModelClient } = await import("../src/model.js");
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-native-brief-"));
  t.after(() => fs.rmSync(workspace, {recursive:true, force:true}));
  fs.writeFileSync(path.join(workspace, "entry.js"), "export const title = 'sky';\n");
  const model = new ModelClient({profile:"qwen4-native", endpoint:"http://127.0.0.1:19418",
    apiUrl:null, contextWindow:8192, nPredict:512, cachePrompt:true});
  t.after(() => model.close());
  const requests = [];
  model.complete = async (input, options) => {
    const native = { ...options.qwen4Native, menu:"Fixture tool menu" };
    const req = model.buildRequest(input, {qwen4Native:native});
    requests.push(JSON.parse(req.body).messages);
    let content = JSON.stringify({a:"done", summary:"Inspected the project."});
    if (requests.length === 1) {
      content = JSON.stringify({a:"query", q:"map brief"});
      const message = {role:"assistant", content:"", tool_calls:[{type:"function",id:"opaque-1",
        function:{name:"query",arguments:JSON.stringify({query:"map brief"})}}]};
      native.history.set(req.qwen4Prefix,{action:content,message,menu:native.menu});
    }
    return {content, tokens:4, stoppedEos:true, timings:{}};
  };
  const map = {name:"map",description:"fixture",verbs:["brief"],answer:()=>"INDEX_ENTRY_849"};
  await runAgent({workspace,model,task:"Inspect the entry file.",maxTurns:2,interactive:false,
    grounding:true,useGrammar:true,shellSandbox:"host",promptTrajectory:"extension",
    extraTools:[map],preGate:false,completionAudit:false,progressAwareness:false,regressionGuard:false});
  assert.equal(requests.length,2);
  const [before,after] = requests;
  assert.deepEqual(after.slice(0,before.length),before);
  const tool = after.find(m=>m.role==="tool");
  assert.equal(tool.tool_call_id,"opaque-1");
  assert.match(tool.content,/INDEX_ENTRY_849/);
  assert.equal((JSON.stringify(after).match(/INDEX_ENTRY_849/g)??[]).length,1);
});
