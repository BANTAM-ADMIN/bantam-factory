import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import test from 'node:test';
import {buildCommonplaceExperience} from '../src/commonplace-experience.js';
import {createCommonplaceTool} from '../src/commonplace.js';
import {runAgent} from '../src/agent.js';

const digest=s=>crypto.createHash('sha256').update(s).digest('hex');
function completed(){return {done:true,verification:{status:'pass',detail:'All checks passed.'},integrity:{clean:true},
 turns:[{action:{a:'shell',c:'node check.mjs'},observation:'Expected plain object; received a null prototype.',shellExecution:{exitCode:1}},
 {action:{a:'replace',p:'app.js'},observation:'Applied replacement.',editApplied:true},
 {action:{a:'shell',c:'node check.mjs'},observation:'All checks passed.',shellExecution:{exitCode:0}}],
 skillLearned:{title:'Respect object prototypes',approach:'Compare the actual returned value with the required object contract.',triggers:['prototype','object']}};}

test('only completed, verified, integrity-clean coding work qualifies, with no state IO for rejected work',async()=>{
 let reads=0,requests=0;
 const tool=createCommonplaceTool({readFile(){reads++;throw Error('Unexpected IO');},fetchImpl(){requests++;throw Error('Unexpected IO');}});
 try{
  for(const change of [{done:false},{responded:true},{interrupted:true},{blocked:{}},{verification:{status:'fail'}},{verification:null},{integrity:null},{integrity:{clean:false}},{turns:[]}]){
   const result={...completed(),...change};
   assert.equal(buildCommonplaceExperience({task:'Repair a value contract',result}),null);
   assert.equal(await tool.captureRun({task:'Repair a value contract',result}),null);
  }
  assert.equal(reads,0);assert.equal(requests,0);
 }finally{await tool.close();}
});

test('a bounded experience preserves the actual failure/edit/check trail, hashes and existing skill',t=>{
 const workspace=fs.mkdtempSync(path.join(os.tmpdir(),'bantam-experience-'));t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));
 fs.writeFileSync(path.join(workspace,'app.js'),'export const fixed = true;');
 const result=completed();result.turns[0].rawObservation='X'.repeat(1200);
 const packet=buildCommonplaceExperience({task:'Repair the value contract',workspace,result,producer:'Fixture'});
 assert.deepEqual(packet.events.map(e=>e.outcome),['failure','edit','check']);
 assert.equal(packet.events[0].observation.length,700);assert.equal(packet.events[0].observation_truncated,true);
 assert.equal(packet.events[0].observation_sha256,digest('X'.repeat(1200)));
 assert.equal(packet.files[0].sha256,digest('export const fixed = true;'));
 assert.equal(packet.skill.approach,result.skillLearned.approach);
 assert.ok(!JSON.stringify(packet).includes(workspace));assert.ok(!JSON.stringify(packet).includes('reasoning'));
});

test('eligible capture uses only the memory endpoint, no generation or evidence session, and supports read-only client configuration',async()=>{
 const calls=[];const tool=createCommonplaceTool({env:{COMMONPLACE_CONFIG:'/absent'},config:{url:'http://127.0.0.1:18486',token:'fixture-commonplace-secret-token'},
  readFile(){const e=Error('missing');e.code='ENOENT';throw e;},fetchImpl:async(url,options)=>{
   calls.push({url:String(url),body:JSON.parse(options.body)});
   return {ok:true,json:async()=>({model_requests:0,result:{record_id:'retained',saved:true}})};
  }});
 try{const receipt=await tool.captureRun({task:'Repair the value contract',result:completed()});
  assert.equal(receipt.saved,true);assert.equal(calls.length,1);assert.equal(calls[0].url,'http://127.0.0.1:18486/v1/memory');
  assert.equal(calls[0].body.op,'experience');assert.equal(calls[0].body.session_id,undefined);
 }finally{await tool.close();}
 const disabled=createCommonplaceTool({config:{captureJobs:false},readFile(){const e=Error('missing');e.code='ENOENT';throw e;},fetchImpl(){throw Error('No request permitted');}});
 try{assert.equal(await disabled.captureRun({task:'Repair the value contract',result:completed()}),null);}finally{await disabled.close();}
});

test('a service failure cannot invalidate an otherwise verified completed agent job',async t=>{
 const workspace=fs.mkdtempSync(path.join(os.tmpdir(),'bantam-capture-job-'));t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));
 fs.writeFileSync(path.join(workspace,'app.js'),'export const value = 0;');
 const actions=[{a:'write_file',p:'app.js',content:'export const value = 1;\n'},{a:'done',summary:'Implemented the value.'}];
 const model={assistantPrefill:'',actTemperature:0,async complete(){return {content:JSON.stringify(actions.shift()),tokens:1,stoppedEos:true,timings:{}};}};
 const result=await runAgent({task:'Set the exported value to one.',workspace,model,maxTurns:4,grounding:false,useGrammar:false,
  shellSandbox:'host',preGate:false,progressAwareness:false,verificationScript:'node --input-type=module -e "import(\'./app.js\').then(m=>{if(m.value!==1)process.exit(1)})"',
  postVerifyIntegrity:async()=>({clean:true}),commonplace:{url:'http://127.0.0.1:1',token:'fixture-commonplace-secret-token'}});
 assert.equal(result.done,true);assert.equal(result.verification.status,'pass');
 assert.equal(result.commonplaceExperience.saved,false);assert.match(result.commonplaceExperience.error,/fetch|connect|port/i);
});
