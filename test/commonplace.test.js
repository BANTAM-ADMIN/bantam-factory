import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import test from 'node:test';
import {createCommonplaceTool,commonplaceEnabled,commonplaceCommand} from '../src/commonplace.js';
import {parseArgs} from '../src/cli-args.js';
import {runAgent} from '../src/agent.js';

const token='commonplace-test-token-long-enough';
const absent={COMMONPLACE_CONFIG:path.join(os.tmpdir(),'commonplace-nonexistent-fixture-config.json')};
function scripted(actions) {
  return {assistantPrefill:'',actTemperature:null,prompts:[],requestCursor(){return this.prompts.length;},async complete(prompt){
    this.prompts.push(String(prompt));assert.ok(actions.length,'Unexpected model call');
    return {content:JSON.stringify(actions.shift()),tokens:1,stoppedEos:true,stoppedLimit:false,timings:{}};
  }};
}
async function fixture(t,{source='A pinned source supports the finding.',handler}={}) {
  const calls=[];const server=http.createServer(async(req,res)=>{
    if(req.headers.authorization!=='Bearer '+token){res.writeHead(401);res.end('{}');return;}
    const chunks=[];for await(const c of req)chunks.push(c);
    const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString()):null;
    calls.push({url:req.url,body});res.setHeader('content-type','application/json');
    if(handler){await handler(req,res,body);return;}
    if(req.url==='/v1/status'){res.end(JSON.stringify({tools_alive:true,recording:true}));return;}
    res.end(JSON.stringify({session_id:'11111111-1111-4111-8111-111111111111',model_requests:0,
      ...(body?.op==='close'?{closed:true}:{result:body?.op==='note'?{record_id:'saved-note',active:true}:{evidence:[{id:'P1',text:source,title:'Fixture',source_sha256:'fixture-hash'}],status:'partial_context'}})}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  return {calls,url:`http://127.0.0.1:${server.address().port}`};
}

test('Commonplace is off by default and explicit false overrides an enabled environment',()=>{
  assert.equal(commonplaceEnabled(undefined,{}),false);
  assert.equal(commonplaceEnabled(undefined,{BANTAM_COMMONPLACE:'1'}),true);
  assert.equal(commonplaceEnabled(false,{BANTAM_COMMONPLACE:'1'}),false);
  assert.equal(commonplaceEnabled({enabled:false},{}),false);
  assert.equal(commonplaceEnabled(true,{}),true);
});

test('launch flags are boolean and never consume task words',()=>{
  assert.deepEqual(parseArgs(['run','--commonplace','explain','the','code'])._,['run','explain','the','code']);
  assert.equal(parseArgs(['run','--no-commonplace']).commonplace,undefined);
  assert.equal(parseArgs(['run','--no-commonplace'])['no-commonplace'],true);
});

test('on/off/status switches are session-local and do no IO while disabled',async()=>{
  let reads=0,requests=0;const env={};
  const options={env,readFile(){reads++;throw Error('Must not read');},fetchImpl(){requests++;throw Error('Must not connect');}};
  assert.match(await commonplaceCommand('status',options),/off/);
  assert.match(await commonplaceCommand('on',options),/on/);assert.equal(env.BANTAM_COMMONPLACE,'1');
  assert.match(await commonplaceCommand('off',options),/off/);assert.equal(env.BANTAM_COMMONPLACE,undefined);
  assert.equal(reads,0);assert.equal(requests,0);
});

test('an enabled but unused tool does not read credentials or contact the service',async()=>{
  const tool=createCommonplaceTool({readFile(){throw Error('Unexpected credential access');},fetchImpl(){throw Error('Unexpected network access');}});
  await tool.close();
});

test('direct memory keeps a scoped evidence session, preserves source text and saves only delivered citations',async t=>{
  const f=await fixture(t),tool=createCommonplaceTool({env:absent,config:{url:f.url,token},question:'A question',producer:'Fixture Qwen'});
  await assert.rejects(tool.answer('note '+JSON.stringify({kind:'finding',text:'Guess [P1].'})),/delivered/);
  const read=JSON.parse(await tool.answer('search a source'));
  assert.equal(read.result.evidence[0].source_sha256,'fixture-hash');assert.equal(read.model_requests,0);
  await assert.rejects(tool.answer('note '+JSON.stringify({kind:'finding',text:'Guess [P99].'})),/delivered/);
  const saved=JSON.parse(await tool.answer('note '+JSON.stringify({kind:'finding',text:'A supported finding [P1].'})));
  assert.equal(saved.result.record_id,'saved-note');
  await tool.close();assert.deepEqual(f.calls.map(c=>c.body.op),['search','note','close']);
  assert.equal(f.calls[1].body.session_id,read.session_id);
  assert.ok(f.calls.every(c=>c.url==='/v1/memory'));
});

test('memory client cannot delegate research, launch models or contact remote origins',async()=>{
  let calls=0;
  const tool=createCommonplaceTool({env:absent,config:{url:'https://example.invalid',token},fetchImpl(){calls++;}});
  await assert.rejects(tool.answer('research delegate this'),/Use commonplace/);
  await assert.rejects(tool.answer('search a subject'),/local HTTP/);
  assert.equal(calls,0);await tool.close();
});

test('oversized evidence is rejected as a whole and cannot become note support',async t=>{
  const f=await fixture(t,{source:'X'.repeat(25000)}),tool=createCommonplaceTool({env:absent,config:{url:f.url,token}});
  await assert.rejects(tool.answer('search source'),/evidence window/);
  await assert.rejects(tool.answer('note '+JSON.stringify({kind:'finding',text:'Guess [P1].'})),/delivered/);
  await tool.close();assert.equal(f.calls.filter(c=>c.body.op==='note').length,0);
});

test('caller cancellation propagates to the memory HTTP request',async t=>{
  let entered;const started=new Promise(resolve=>entered=resolve);
  const f=await fixture(t,{handler:async()=>entered()});
  const controller=new AbortController(),tool=createCommonplaceTool({env:absent,config:{url:f.url,token},signal:controller.signal});
  const call=tool.answer('search a subject');const check=assert.rejects(call);
  await started;controller.abort();await check;await tool.close();
});

test('official agent registers memory without a code index and receives complete bounded evidence',async t=>{
  const source='A'.repeat(10000)+' COMPLETE-SOURCE-END',f=await fixture(t,{source});
  const workspace=fs.mkdtempSync(path.join(os.tmpdir(),'bantam-commonplace-'));
  t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));
  const model=scripted([{a:'query',q:'commonplace search a subject'},
    {a:'query',q:'commonplace note '+JSON.stringify({kind:'finding',text:'A bounded finding [P1].'})},
    {a:'respond',text:'The source supports the finding [P1].'}]);
  const result=await runAgent({task:'Research a subject.',workspace,model,maxTurns:4,interactive:true,grounding:false,useGrammar:false,shellSandbox:'host',
    commonplace:{url:f.url,token}});
  assert.equal(result.responded,true);assert.equal(result.turns[0].queryTool,'commonplace');
  assert.match(model.prompts[0],/Commonplace is optional world knowledge/);
  assert.match(model.prompts[1],/COMPLETE-SOURCE-END/);
  assert.ok(f.calls.some(c=>c.body.op==='note'));assert.equal(f.calls.at(-1).body.op,'close');
});

test('disabled official agent makes no memory requests and keeps its normal prompt',async t=>{
  const f=await fixture(t),workspace=fs.mkdtempSync(path.join(os.tmpdir(),'bantam-commonplace-off-'));
  t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));
  const previous=process.env.BANTAM_COMMONPLACE;process.env.BANTAM_COMMONPLACE='1';
  try {
    const model=scripted([{a:'respond',text:'Four.'}]);
    const result=await runAgent({task:'What is two plus two?',workspace,model,maxTurns:2,interactive:true,grounding:false,useGrammar:false,shellSandbox:'host',commonplace:false});
    assert.equal(result.responded,true);assert.equal(f.calls.length,0);
    assert.doesNotMatch(model.prompts[0],/Commonplace is optional world knowledge|commonplace search/);
  } finally {if(previous===undefined)delete process.env.BANTAM_COMMONPLACE;else process.env.BANTAM_COMMONPLACE=previous;}
});

test('an unavailable optional service produces a tool error and ordinary actions can continue',async t=>{
  const f=await fixture(t,{handler:async(req,res)=>{res.writeHead(503);res.end(JSON.stringify({error:{code:'unavailable',message:'Fixture offline'}}));}});
  const workspace=fs.mkdtempSync(path.join(os.tmpdir(),'bantam-commonplace-offline-'));t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));
  const model=scripted([{a:'query',q:'commonplace search subject'},{a:'respond',text:'The optional memory is unavailable; no supported answer was established.'}]);
  const result=await runAgent({task:'Research a subject.',workspace,model,maxTurns:3,interactive:true,grounding:false,useGrammar:false,shellSandbox:'host',commonplace:{url:f.url,token}});
  assert.equal(result.responded,true);assert.match(model.prompts.at(-1),/Fixture offline/);
});
