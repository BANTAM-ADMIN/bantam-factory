import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Executor, withNodeTestTimeout } from "../src/executor.js";
import { followUpController } from "../src/factory/swarm-followups.js";
import { groupCommand, publicSteps } from "../src/factory/public-steps.js";
import { isConfiguredAuditCommand } from "../src/verification-command.js";

function fixture(t) {
  const workspace=fs.mkdtempSync(path.join(os.tmpdir(),"bantam-steps-"));
  t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));
  const file="a.mjs", original="original", notes=[];
  fs.writeFileSync(path.join(workspace,file),"example");
  fs.writeFileSync(path.join(workspace,"public.check.mjs"),original);
  let count=0;
  const args={workspace,file,original,
    followUps:[1,2,3].map(i=>({request:"add "+i,check:"check "+i,public:true})),delivered:()=>count,emit:v=>notes.push(v)};
  const list=()=>fs.readdirSync(workspace).sort();
  const read=()=>list().filter(s=>s.endsWith(".check.mjs")).map(f=>fs.readFileSync(path.join(workspace,f),"utf8")).sort();
  return {args,list,notes,read,workspace,advance:()=>count++};
}

test("the read-only supervisor reveals only the current public stage and rechecks every stage at the end",async t=>{
  const {args,workspace,list,notes,read}=fixture(t);
  const ctl=followUpController({...args,publicBatch:args,batchPublicChecks:true,checkRevision(){assert.fail("expected proof reuse");}});
  const verify=ctl.factoryPublicTests;
  assert.equal(ctl.verificationWorkspaceReadOnly,true);
  const clean=list();
  for (const [i,want] of [[],[1],[2],[1,2,3]].entries()) {
    const {receipt}=await verify.run(workspace,async()=>{
      assert.deepEqual(read(),[...want.map(n=>"check "+n),"original"]);
      return true;
    });
    assert.deepEqual(list(),clean);
    const result=await ctl.inspectionBoundary({reason:"completion",publicReceipt:receipt});
    assert.equal(result.allowDone,i===3);
    if(i!==3)assert.equal(ctl.drainInjections()[0].milestone,i+1);
    assert.equal(verify.consume(receipt,[]),false);
  }
  assert.deepEqual(notes.filter(n=>n.type==="follow_up_check").map(n=>n.number),[1,2,1,2,3]);
});
test("receipts are live, single-use and bound to the source and the step",async t=>{
  const {args,workspace,advance}=fixture(t);
  const suite=publicSteps(args);
  advance();
  const proof=(await suite.run(workspace,async()=>null)).receipt;
  const checks=[args.followUps[0]];
  assert.equal(suite.consume(structuredClone(proof),checks),false);
  assert.equal(suite.consume(proof,checks),true);
  assert.equal(suite.consume(proof,checks),false);
  const proof2=(await suite.run(workspace,async()=>null)).receipt;
  fs.writeFileSync(path.join(workspace,args.file),"changed");
  assert.equal(suite.consume(proof2,checks),false);
  const proof3=(await suite.run(workspace,async()=>null)).receipt;
  advance();
  assert.equal(suite.consume(proof3,checks),false);
  await assert.rejects(suite.run(os.tmpdir(),async()=>null),/wrong owner/);
});
test("no private step can enter a public suite and temporary files are removed on errors",async t=>{
  const {args,workspace,list,advance}=fixture(t);
  assert.throws(()=>publicSteps({...args,followUps:[{check:"hidden",public:false}]}),/public/);
  const suite=publicSteps(args);
  advance();
  const clean=list();
  await assert.rejects(suite.run(workspace,()=>{throw Error("interrupted");}),/interrupted/);
  assert.deepEqual(list(),clean);
  fs.writeFileSync(path.join(workspace,"public-forged.check.mjs"),"injected");
  await assert.rejects(suite.run(workspace,()=>assert.fail()),/unexpected public/);
});
test("a manual or stale completion still runs the original separate follow-up checks",async t=>{
  const {args}=fixture(t);
  const calls=[];
  const ctl=followUpController({...args,publicBatch:args,batchPublicChecks:true,
    async checkRevision(body){calls.push(body);return {pass:true,status:"pass"};}});
  await ctl.inspectionBoundary({reason:"completion"});
  ctl.drainInjections();
  await ctl.inspectionBoundary({reason:"completion",publicReceipt:{source:"invented"}});
  assert.deepEqual(calls,["check 1"]);
});
test("executor honors only an explicit controller read-only test option in offline Docker",async t=>{
  const {workspace}=fixture(t),calls=[];
  assert.ok(isConfiguredAuditCommand(withNodeTestTimeout(groupCommand,120000),groupCommand));
  const executor=new Executor(workspace,{shellSandbox:"docker",shellNetwork:false,
    processRunner:async(file,args)=>{calls.push([file,args]);return {code:0,stdout:"# pass 2\n# fail 0",stderr:""};}});
  const action={a:"shell",c:groupCommand};
  const result=await executor.execute(action,{readOnlyTest:true});
  assert.equal(calls.length,1,result.observation);
  const [docker,args]=calls[0];
  assert.equal(docker,"docker");
  assert.ok(args.includes(workspace+":"+workspace+":ro"));
  assert.equal(args[args.indexOf("--network")+1],"none");
  assert.equal(result.shellExecution.workspaceReadOnly,true);
  await executor.execute({...action,readOnlyTest:true});
  assert.ok(calls[1][1].includes(workspace+":"+workspace+":rw"));
});
