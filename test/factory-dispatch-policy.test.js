import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateWeights, policyOrder, readPolicy, schedulingFeatures, rankedIndices, factors } from '../src/factory/dispatch-policy.js';
import { runFactorySwarm } from '../src/factory/swarm-cell.js';

const weights=Object.fromEntries(factors.map(k=>[k,k==='work'?1:0]));
test('priority only changes order, never who is eligible',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dispatch-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dispatchPolicy=path.join(root,'policy.json');
  const payload={schema:1,weights,costs:{small:{work:1,verify:1},large:{work:8,verify:1},last:{work:10,verify:1}}};
  fs.writeFileSync(dispatchPolicy,JSON.stringify(payload));
  const modules=[{id:'small',deps:[]},{id:'large',deps:[]},{id:'last',deps:['large','small']}];
  assert.deepEqual(policyOrder(modules,readPolicy(dispatchPolicy)),['last','large','small']);
  const file=path.join(root,'plan.json');
  for(const id of ['small','large','last','release'])fs.writeFileSync(path.join(root,id+'.test'),'check '+id);
  fs.writeFileSync(file,JSON.stringify({schema:1,modules:modules.map(({id,deps})=>({id,brief:id,dependsOn:deps,test:id+'.test'})),releaseTest:'release.test'}));
  const started=[];
  const result=await runFactorySwarm({file,root,jobId:'job',agentMode:'adaptive',agentLoop:true,dispatchPolicy,
    worker:{model:'Qwen4-35B-A3B-Heretic',slots:1},
    runAgentOwner:async ({id,sources})=>{
      started.push(id);
      if(id==='last')assert.deepEqual([...sources.keys()].sort(),['large','small']);
      return {source:'export const value=1;',cell:{status:'released'}};
    },verifier:async()=>({status:'pass',pass:true})});
  assert.equal(result.status,'released');
  assert.deepEqual(started,['large','small','last']);
  assert.deepEqual(result.dispatch.weights,weights);
  assert.throws(()=>validateWeights({...weights,bogus:1}));
  assert.throws(()=>validateWeights({...weights,work:12.5}));
  fs.writeFileSync(dispatchPolicy,JSON.stringify({...payload,costs:{x:{work:-1,verify:1}}}));
  assert.throws(()=>readPolicy(dispatchPolicy));
});

test('priority accounts for verification time and downstream work at a join', () => {
  const jobs = [
    { id: 'a', deps: [], work: 2, verify: 4 },
    { id: 'b', deps: [], work: 3, verify: 2 },
    { id: 'c', deps: ['a', 'b'], work: 1, verify: 2 },
  ];
  const features = schedulingFeatures(jobs);
  assert.deepEqual(features.map(row => row.chain), [1, 8 / 9, 3 / 9]);
  assert.deepEqual(features.map(row => row.depth), [1, 1, .5]);
  assert.deepEqual(rankedIndices(features, weights), [1, 0, 2]);
  assert.deepEqual(rankedIndices(features, { ...weights, work: 0, chain: 1 }), [0, 1, 2]);
});
