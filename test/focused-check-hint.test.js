import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runAgent } from "../src/agent.js";
import { focusedCheckHint as hint } from "../src/logic/file-work-guidance.js";

const task = "Fix the price in rates.py.";
const marker = "For a custom check, assert expected results directly";

test("suggests one check without putting project content into the advice", () => {
  const line = hint(task,"rates.py");
  assert.ok(line.startsWith(marker));
  assert.equal(line,hint("Update the badge color.","config.json"));
  assert.doesNotMatch(line,/rates|price|badge|config/);
  for (const file of ["readme.md","app.mjs","rates.py.txt",null]) assert.equal(hint(task,file),"");
});

test("gives way to existing procedures and user instructions", () => {
  for (const text of ["Run a local test.", "Use the docstring.", "Do not verify.", "Do not check it.",
    "Print these examples.", "Do not run shell commands.", "Skip verification.", "Use pytest", "No checks.", null]) {
    assert.equal(hint(text,"rates.py"),"");
  }
});

async function capture(t, settings={}, fail=false) {
  const workspace=fs.mkdtempSync(path.join(os.tmpdir(),"first-check-"));
  t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));
  fs.writeFileSync(path.join(workspace,"rates.py"),"price = 10\ntax = 1\n");
  const actions=[
    {a:"read_file",p:"rates.py"},
    {a:"replace",p:"rates.py",old:fail?"not here":"price = 10",new:"price = 11"},
    {a:"replace",p:"rates.py",old:"tax = 1",new:"tax = 2"},
    {a:"done",summary:"Edited the rates."},
  ];
  const prompts=[];
  const model={assistantPrefill:"",profile:{nativeTools:true},nPredict:4096,stop:[],async complete(prompt) {
    prompts.push(String(prompt));
    return {content:JSON.stringify(actions.shift()??{a:"done",summary:"No additional changes."}),tokens:16};
  }};
  const result=await runAgent({model,workspace,task,grounding:false,useGrammar:true,thinkMode:"off",maxTurns:4,
    shellSandbox:"docker",shellNetwork:false,...settings});
  return {prompts,turns:result.turns,files:fs.readFileSync(path.join(workspace,"rates.py"),"utf8")};
}

test("a real edit emits one hint and no verification credit",async t=>{
  const {prompts,turns,files}=await capture(t);
  assert.equal(files,"price = 11\ntax = 2\n");
  assert.equal(turns.filter(v=>v.observation?.includes(marker)).length,1);
  assert.equal(prompts[1].includes(marker),false);
  assert.ok(prompts[2].includes(marker));
  assert.ok(!turns[1].verificationEvidence && !turns[1].shellExecution);
});

test("a rejected edit cannot trigger the note",async t=>{
  const {turns}=await capture(t,{},true);
  assert.ok(!turns[1].observation.includes(marker));
});

test("leaves interactive, non-native and host workflows alone",async t=>{
  for (const opts of [{interactive:true},{useGrammar:false},{shellSandbox:"host"},{shellNetwork:true}]){
    const {turns}=await capture(t,opts);
    assert.ok(turns.length>=2);
    assert.ok(!turns.some(v=>v.observation?.includes(marker)));
  }
});
