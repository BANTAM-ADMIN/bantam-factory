import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkSources } from '../src/factory/swarm-cell.js';
import { canGroupPublic, followUpController } from '../src/factory/swarm-followups.js';

const pass={pass:true,status:'pass'};
const fail={pass:false,status:'fail',detail:'do not copy process output'};
const fixtures = [
  {request:'Add one', check:'check-one', public:true},
  {request:'Add two', check:'check-two', public:true},
  {request:'Add three', check:'check-three', public:true},
];

async function setup(followUps=fixtures, enabled=true) {
  const calls=[], events=[];
  let verify = ()=>pass;
  const ctl = followUpController({followUps, file:'sample.mjs', batchPublicChecks:enabled,
    checkRevision(body){calls.push(body); return verify(body);},emit:e=>events.push(e)});
  const submit=()=>ctl.inspectionBoundary({reason:'completion'});
  for(let i=0;i<followUps.length;i++) {
    assert.equal((await submit()).allowDone,false);
    assert.equal(calls.length,i);
    if(i) assert.equal(calls[i-1],fixtures[i-1].check);
    ctl.drainInjections();
  }
  calls.length=0;
  return {calls,events,ctl,submit,setCheck(f){verify=f;}};
}

test('public batch checks only fully delivered requests and emits one result per milestone',async()=>{
  const {calls,events,submit}=await setup();
  assert.equal((await submit()).allowDone,true);
  assert.deepEqual(calls,[fixtures.map(f=>f.check)]);
  assert.deepEqual(events.filter(e=>e.batch===3).map(e=>e.number),[1,2,3]);
});

test('one private check or disabled grouping keeps every request isolated',async()=>{
  for (const opts of [[fixtures,false],[[...fixtures.slice(0,2),{...fixtures[2],public:false}]]]) {
    const {calls,submit}=await setup(...opts);
    assert.equal((await submit()).allowDone,true);
    assert.deepEqual(calls,fixtures.map(f=>f.check));
  }
  assert.equal(canGroupPublic(new Array(17).fill(fixtures[0])),false);
  assert.equal(canGroupPublic([fixtures[1],{check:'no visibility declaration'}]),false);
});

test('a group failure diagnoses the individual failing public request and never passes on retry alone',async()=>{
  const {calls,submit,setCheck,ctl}=await setup();
  setCheck(x=>Array.isArray(x)||x==='check-two'? fail:pass);
  assert.equal((await submit()).allowDone,false);
  assert.deepEqual(calls, [fixtures.map(f=>f.check),'check-one','check-two']);
  const note=ctl.drainInjections()[0].text;
  assert.match(note,/check-two/);
  assert.doesNotMatch(note,/check-one|check-three|process output/);
  setCheck(x=>Array.isArray(x)?fail:pass);
  await assert.rejects(submit,/inconsistent/);
  setCheck(()=>({pass:false,status:'timeout'}));
  await assert.rejects(submit,/timeout/);
});

test('grouped checks have separate, quoted files in the same restricted read-only test run', async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"factory-check's-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const bodies=fixtures.map(f=>f.check);
  let ran=false;
  const result=await checkSources(new Map([['sample','export const value=4;']]),bodies,
    async(work,command,timeout,opts)=>{
      ran=true;
      assert.equal(opts.shellNetwork,false);
      assert.equal(opts.shellSandbox,'docker');
      assert.equal(timeout,30000);
      assert.deepEqual(opts.readOnlyHostFiles.map(f=>fs.readFileSync(f,'utf8')),bodies);
      assert.match(command,/^node --test --test-concurrency=1 /);
      assert.equal(command.match(/\.test\.mjs/g).length,bodies.length);
      assert.ok(command.includes("'\\''"));
      assert.deepEqual(fs.readdirSync(work),['sample.mjs']);
      return pass;
    },root);
  assert.equal(result,pass);
  assert.equal(ran,true);
  assert.deepEqual(fs.readdirSync(root),[]);
  await assert.rejects(checkSources(new Map(),[],null,root),/invalid group/);
});

test('only the next approved milestone receives a fold marker and cumulative operator text',async()=>{
  let ok=false;
  const ctl=followUpController({followUps:fixtures,file:'a.mjs',emit(){},checkRevision(){return ok?pass:fail;}});
  const receive=async()=>{
    assert.equal((await ctl.inspectionBoundary({reason:'completion'})).allowDone,false);
    return ctl.drainInjections()[0];
  };
  const one=await receive();
  assert.equal(one.milestone,1);
  assert.deepEqual(ctl.factoryRequests(),['Add one']);
  assert.doesNotMatch(one.text,/Add two/);
  const failed=await receive();
  assert.equal(failed.milestone,undefined);
  assert.match(failed.text,/check-one/);
  ok=true;
  const two=await receive();
  assert.equal(two.milestone,2);
  assert.match(two.text,/Add one[\s\S]*Add two/);
  assert.doesNotMatch(two.text,/Add three/);
  assert.deepEqual(ctl.factoryRequests(),['Add one','Add two']);
});
