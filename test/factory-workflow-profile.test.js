import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { inOwner, measuredWorkflow, recordNativeRequest, recordWorkflowEvent, saveWorkflow, stage, summarizeWorkflow } from '../src/workflow-profile.js';
import { priorityOrder, agentAdmission } from '../src/factory/swarm-schedule.js';
import { qwen4TurnMenu } from '../src/qwen4-tools.js';

test('workflow intervals account for overlap without counting overlapping wall twice', () => {
  const spans = [[10, 30], [0, 20], [12, 8], [45, 5]].map(([startMs, ms]) => ({name:'model.request',startMs,ms}));
  const stats = summarizeWorkflow({spans,requests:[],dropped:0,wallMs:50},3);
  assert.equal(stats.stages['model.request'].sumMs,63);
  assert.equal(stats.stages['model.request'].coveredMs,45);
  assert.equal(stats.requestSlotFraction,0.42);
  assert.equal(stats.requests.fresh,null);
});

test('profiles separate owners and jobs, never write prompt, code or error strings and keep unknown cache counts unknown', async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'bantam-metrics-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file=path.join(root,'workflow.json');
  await measuredWorkflow(true, async profile=>{
    await Promise.all(['alpha','beta'].map((name,i)=>inOwner(name,async ()=>{
      await stage('test.wait',()=>delay(1));
      assert.throws(()=>stage('test.throw',()=>{throw Error('secret');}));
      recordWorkflowEvent({type:'context_trim',inputTokens:200,observation:'secret'});
      for (const commonPrefixTokens of [null,50]) {
        recordNativeRequest({result:{usage:{inputTokens:100},tokens:6,content:'secret',
          qwen4ReportedCacheHitTokens:i===1 ? undefined : 35},commonPrefixTokens,rendered:{inputTokens:100,tokens:[1,2,3]},contextTokens:2048,reserve:500});
      }
    })));
    saveWorkflow(profile,file,2);
  });
  const text=fs.readFileSync(file,'utf8');
  assert.doesNotMatch(text,/secret/);
  const {summary:s}=JSON.parse(text);
  assert.equal(s.requests.count,4);
  assert.equal(s.requests.measured,2);
  assert.equal(s.requests.hitRate,0.35);
  assert.equal(s.requests.fresh,130);
  assert.equal(s.prefixShortfall,15);
  assert.equal(s.remainingAfterReserve.min,1192);
  assert.equal(s.stages['test.throw'].errors,2);
  assert.equal(s.first.count,2);
  assert.equal(s.counts.context_trim,2);
  await measuredWorkflow(false,async p=>assert.equal(p,null));
  await measuredWorkflow(true,async p=>assert.equal(p.requests.length,0));
});

test('admission lets inspections overlap, preserves FIFO, and releases once on early completion or failure', async ()=>{
  const run=agentAdmission(1);
  const order=[];
  let done;
  const inspecting=new Promise(r=>{done=r;});
  const a=run(async release=>{order.push('a');release();release();await inspecting;order.push('checked');});
  const b=run(async()=>{order.push('b');throw Error('failed');});
  const c=run(async()=>{order.push('c');done();});
  await Promise.all([a,assert.rejects(b,/failed/),c]);
  assert.deepEqual(order,['a','b','c','checked']);
});
test('cancelled admission does not start a queued owner',async()=>{
  const signal=new AbortController();
  const run=agentAdmission(1,signal.signal);
  const a=run(async()=>{signal.abort();});
  const b=run(async()=>assert.fail('unexpected dispatch'));
  await Promise.all([a,assert.rejects(b,{name:'AbortError'})]);
  await assert.rejects(run(()=>{}),{name:'AbortError'});
});
test('dependency chains start first, ties stay in operator order',()=>{
  assert.deepEqual(priorityOrder([{id:'a',deps:[]},{id:'b',deps:[]},{id:'c',deps:['d']},{id:'d',deps:['b']}]),['b','d','a','c']);
});
test('concurrent owners only render a given tool definition once, scoped by endpoint',async t=>{
  const previous=globalThis.fetch;
  t.after(()=>{globalThis.fetch=previous;});
  let requests=0;
  globalThis.fetch=async (_url,o)=>{
    requests++;const body=JSON.parse(o.body);
    assert.equal(body.messages[0].content,'OK');
    return Response.json({prompt:body.chat_template_kwargs.tools ? 'OK' : '# Tools\n<tools>menu</tools><|im_end|>'});
  };
  const cache=new Map();
  const results=await Promise.all(Array.from({length:20},()=>qwen4TurnMenu('http://localhost:81',['write_file'],cache)));
  assert.equal(new Set(results).size,1);
  assert.match(results[0],/menu/);
  assert.equal(requests,2);
  await qwen4TurnMenu('http://localhost:81',['write_file'],cache);
  assert.equal(requests,2);
  await qwen4TurnMenu('http://localhost:82',['write_file'],new Map());
  assert.equal(requests,4);
});

import { followUpController, attachFollowUps } from '../src/factory/swarm-followups.js';
import { qwen4Tools } from '../src/qwen4-tools.js';

test('follow-ups wait for accepted milestones and retain the prior requests after a regression',async()=>{
  const emitted=[],calls=[];
  let fails=true;
  const ctl=followUpController({
    file:'sample.mjs',emit:e=>emitted.push(e),
    followUps:[{request:'Add a color',check:'public-A',public:true},{request:'Add a size',check:'hidden-B',public:false}],
    async checkRevision(check) {calls.push(check);return fails ? {pass:false,status:'fail',detail:'untrusted output'} : {pass:true,status:'pass'};},
  });
  const submit=()=>ctl.inspectionBoundary({reason:'completion'});
  assert.equal(await ctl.inspectionBoundary({reason:'periodic'}),undefined);
  assert.equal((await submit()).allowDone,false);
  assert.equal((await submit()).allowDone,false);
  assert.deepEqual(ctl.factoryRequests(),['Add a color']);
  const first=ctl.drainInjections()[0].text;
  assert.match(first,/Add a color/);assert.doesNotMatch(first,/size|public-A|hidden-B/);
  await submit();
  assert.deepEqual(ctl.factoryRequests(),['Add a color']);
  const correction=ctl.drainInjections()[0].text;
  assert.match(correction,/public-A/);assert.doesNotMatch(correction,/untrusted output|hidden-B/);
  fails=false;
  await submit();
  assert.deepEqual(ctl.factoryRequests(),['Add a color','Add a size']);
  assert.match(ctl.drainInjections()[0].text,/color[\s\S]*size/);
  assert.equal((await submit()).allowDone,true);
  assert.deepEqual(calls,['public-A','public-A','public-A','hidden-B']);
  assert.equal(emitted.filter(e=>e.type==='follow_up').length,2);
});

test('a failed private milestone and its details remain private',async()=>{
  const ctl=followUpController({
    file:'a.mjs',emit(){}, followUps:[{request:'fix',check:'PRIVATE'}],
    async checkRevision(){return {pass:false,status:'fail',detail:'PRIVATE'};},
  });
  for(let i=0;i<2;i++){
    const verdict=await ctl.inspectionBoundary({reason:'completion'});
    assert.equal(verdict.allowDone,false);
    assert.doesNotMatch(ctl.drainInjections()[0].text,/PRIVATE/);
  }
});

test('an operator cannot use the final release check as a follow-up',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'bantam-followups-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.writeFileSync(path.join(root,'check.mjs'),'PRIVATE');
  const file=path.join(root,'requests.json');
  fs.writeFileSync(file,JSON.stringify({schema:1,requests:[{owner:'a',request:'test',test:'check.mjs',public:true}]}));
  const owners=new Map([['a',{id:'a',check:'base'}]]);
  assert.throws(()=>attachFollowUps(file,owners,'PRIVATE'),/distinct/);
  attachFollowUps(file,owners,'FINAL');
  assert.equal(owners.get('a').followUps[0].public,true);
});

test('lean tool definitions only drop optional repair details',()=>{
  for (const name of ['write_file','replace','read_file','done']) {
    const original=qwen4Tools([name])[0].function.parameters;
    const lean=qwen4Tools([name],true)[0].function.parameters;
    assert.deepEqual(lean.required,original.required);
    delete original.properties.repair;
    assert.deepEqual(lean,original);
  }
});

test("time breakdown partitions concurrent work and clips intervals to the measured wall",()=>{
  const spans = [
    ["model.request", -2, 7],["model.request", 3, 7],["model.request", 14, 1],
    ["tool.shell", 6, 6],["tool.shell", 8, 3],["tool.shell", 18, 30],
    ["tool.shell", 30, 1],["not-measured", 0, 20],
  ].map(([name,startMs,ms])=>({name,startMs,ms}));
  const profile=summarizeWorkflow({spans,requests:[],dropped:0,wallMs:20},3);
  assert.deepEqual(profile.coverage,{onlyModelMs:7,onlyShellMs:4,overlapMs:4,otherMs:5});
  assert.deepEqual(summarizeWorkflow({spans:[],requests:[],wallMs:10},1).coverage,
    {onlyModelMs:0,onlyShellMs:0,overlapMs:0,otherMs:10});
});
