import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runAgent } from '../src/agent.js';
import { ModelClient } from '../src/model.js';
import { selectNativeTools } from '../src/factory/agent-mode.js';
import { runFactoryCommand } from '../src/factory-cli.js';
import { runFactoryCodingCell } from '../src/factory/coding-cell.js';
import { runFactorySwarm } from '../src/factory/swarm-cell.js';

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bantam-policy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const native = () => new ModelClient({
  profile:'qwen4-native', endpoint:'http://127.0.0.1:19418', apiUrl:null,
  contextWindow:8192, nPredict:768, cachePrompt:true,
});
const prompt = '<|im_start|>system\nLocal instructions<|im_end|>\n<|im_start|>user\nTask: private A<|im_end|>\n<|im_start|>assistant\n<think></think>';

test('the common tool schema comes before assignments and each later policy change stays after its tool result', t => {
  const client = native();
  t.after(() => client.close());
  const history = new Map();
  const opts = {verbs:['read_file'], thinkMode:'off', menu:'Shared tools', sharedMenu:true, history};
  const first = client.buildRequest(prompt, {qwen4Native:opts});
  const a = JSON.parse(first.body);
  const b = JSON.parse(client.buildRequest(prompt.replace('private A','private B'), {qwen4Native:opts}).body);
  assert.deepEqual(a.messages[0], {role:'system', content:'Local instructions\n\nShared tools'});
  assert.deepEqual(a.messages[0], b.messages[0]);
  assert.match(a.messages[1].content,/private A/);
  assert.match(b.messages[1].content,/private B/);
  const message = {role:'assistant',content:'',tool_calls:[{id:'r1',type:'function',function:{name:'read_file',arguments:'{"path":"x"}'}}]};
  const action = '{"a":"read_file","p":"x"}';
  history.set(first.qwen4Prefix,{action,message,menu:'Shared tools'});
  const next = prompt+action+'<|im_end|>\n<|im_start|>user\n<observation>\nfile A\n</observation><|im_end|>\n<|im_start|>assistant\n<think></think>';
  const reply = JSON.parse(client.buildRequest(next,{qwen4Native:{...opts,verbs:['done'],menu:'Finish only'}}).body);
  assert.deepEqual(reply.messages.slice(0,2),a.messages);
  assert.equal(reply.messages[3].tool_call_id,'r1');
  assert.deepEqual(reply.messages.at(-1),{role:'system',content:'Finish only'});
  assert.deepEqual(reply.tools.map(t => t.function.name),['done']);
  const changed = JSON.parse(client.buildRequest(next.replace('private A','private B'),{qwen4Native:{...opts,verbs:['done'],menu:'Finish only'}}).body);
  assert.doesNotMatch(JSON.stringify(changed),/Shared tools|r1/);
  assert.deepEqual(changed.messages.at(-1),{role:'system',content:'Finish only'});
  const original = JSON.parse(client.buildRequest(prompt,{qwen4Native:{...opts,sharedMenu:false}}).body);
  assert.deepEqual(original.messages.at(-1),{role:'system',content:'Shared tools'});
});

test('reduced menus never expand authority and a retry or repair restores the complete legal set', () => {
  const legal = ['query','write_file','inspect','read_file','shell','done','confirm_edit'];
  const state = {mode:'adaptive',freshFile:true,turn:0};
  assert.deepEqual(selectNativeTools(legal,state),['write_file','read_file']);
  assert.deepEqual(selectNativeTools(legal,{...state,preloadedCheck:true}),['write_file']);
  assert.deepEqual(selectNativeTools(legal,{...state,preloadedCheck:true,retry:true}),legal);
  assert.deepEqual(selectNativeTools(legal,{...state,turn:1}),['write_file','read_file','shell','done']);
  for (const trigger of [{recovery:true},{retry:true},{turn:6},{mode:'shared'},{mode:null}]) {
    assert.deepEqual(selectNativeTools(legal,{...state,...trigger}),legal);
  }
  assert.deepEqual(selectNativeTools(['query','done'],state),['query','done']);
  assert.deepEqual(selectNativeTools(['read_file','done'],state),['read_file','done']);
  assert.deepEqual(selectNativeTools(['shell'],state),['shell']);
});

test('invalid modes and incompatible transports are rejected before dispatch',async t => {
  const root = temporary(t);
  for (const args of [
    ['swarm','run','a.json','--agent-mode','shared'],
    ['swarm','run','a.json','--agent-loop','--agent-mode','bogus'],
    ['build','test','--codex','--agent-mode','adaptive'],
    ['build','test','--agent-mode','focused','--profile','generic','--endpoint','http://localhost:8080'],
    ['list','--agent-mode','shared']
  ]) {
    let message = '';
    assert.equal(await runFactoryCommand(['factory',...args], {cwd:root, stderr:{write:s=>message+=s}}), 2);
    assert.match(message,/--agent-mode/);
  }
  await assert.rejects(runFactorySwarm({agentMode:'focused'}),/requires --agent-loop/);
  await assert.rejects(runFactoryCodingCell({workspace:root,agentMode:'shared',task:'x',verificationScript:'true',
    model:{profile:{nativeTools:true},apiMode:true}}),/local qwen4-native/);
});

async function scriptedBuild(t, replies, { final = 'node inspect.cjs', maxTurns = 8, mode = 'adaptive' } = {}) {
  const dir = temporary(t);
  const workspace = path.join(dir,'original');
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace,'check.cjs'),"require('node:assert/strict').equal(require('./answer.cjs'),42);");
  fs.writeFileSync(path.join(workspace,'inspect.cjs'),"require('node:assert/strict').equal(require('./answer.cjs'),42);");
  fs.writeFileSync(path.join(workspace,'reject.cjs'),'process.exit(1);');
  const model = native();
  t.after(()=>model.close());
  const calls = [], events = [];
  model.complete = async (prompt,opts) => {
    const action = replies[calls.length] ?? {a:'done',summary:'Finished'};
    calls.push({prompt, verbs:opts.qwen4Native?.verbs});
    return {content:JSON.stringify(action),tokens:30};
  };
  // Fixed, test-authored code only. This exercises the real agent and tests
  // without requiring a GPU, network or container runtime in the unit suite.
  const {manifest} = await runFactoryCodingCell({
    workspace,root:path.join(dir,'factory'),jobId:'build',model,
    handoffFile:'answer.cjs',verificationScript:final,focusedVerificationScript:'node check.cjs',
    task:'Create answer.cjs exporting the number 42 as module.exports.',editablePaths:['answer.cjs'],
    shellSandbox:'host',thinkMode:'off',agentMode:mode,maxTurns,
    runAgentFn: options => runAgent({...options,modelSlotCapacity:1,factoryFreshFile:true,
      onEvent(e){events.push(e); options.onEvent(e);}}),
  });
  assert.equal(fs.existsSync(path.join(workspace,'answer.cjs')),false);
  return {manifest,calls,events};
}

const write = value => ({a:'write_file',p:'answer.cjs',content:'module.exports = '+value+';\n'});
test('supervised handoff uses real shell evidence then independent verification',async t=>{
  const {manifest,calls,events} = await scriptedBuild(t,[write(42)]);
  assert.equal(manifest.status,'released');
  assert.equal(manifest.agent.submittedBy,'factory-supervisor');
  assert.equal(manifest.agentMode,'adaptive');
  assert.equal(manifest.finalInspection.pass,true);
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0].verbs,['read_file','write_file']);
  assert.deepEqual(events.filter(e=>e.type==='action').map(e=>e.action.a),['write_file','shell','done']);
});

test('a failed check goes back to the model and a later repair is rechecked',async t=>{
  const {manifest,calls,events} = await scriptedBuild(t,[write(41),{a:'replace',p:'answer.cjs',old:'41',new:'42'}]);
  assert.equal(manifest.status,'released');
  assert.ok(calls[1].verbs.includes('inspect'));
  assert.match(calls[1].prompt,/41/);
  assert.equal(events.filter(e=>e.type==='factory_handoff_verification').length,2);
  assert.equal(events.filter(e=>e.type==='factory_handoff').length,1);
});

test('a passing focused check cannot release a failing final inspection',async t=>{
  const {manifest} = await scriptedBuild(t,[write(42)],{final:'node reject.cjs'});
  assert.notEqual(manifest.status,'released');
  assert.equal(manifest.finalInspection.pass,false);
});

test('a rejected edit cannot trigger supervised verification or submission',async t=>{
  const {manifest,events} = await scriptedBuild(t,[{...write(42),p:'check.cjs'}],{maxTurns:1});
  assert.notEqual(manifest.status,'released');
  assert.ok(!events.some(e => e.type==='factory_handoff_verification'||e.type==='factory_handoff'));
});

import { verifiedHandoff } from '../src/factory/agent-mode.js';
test('only an immediate matching successful supervisor execution can provide the handoff proof',()=>{
  const command='node --test public.check.mjs', executedCommand='node --test --test-timeout=30000 public.check.mjs';
  const evidence={generation:2,command,executedCommand,configuredCommand:command,status:'pass',source:'shell',
    workspaceReadOnly:false,statusScope:'execution',counts:{passed:1,failed:0},outputSha256:'receipt'};
  const pending={generation:2,turn:4,command,verification:{status:'pass'},evidence};
  const shellExecution={generation:2,command,executedCommand,exitCode:0,pipefail:true,sandbox:'docker:test',workspaceReadOnly:false};
  const previous={actionSource:'factory-supervisor',action:{a:'shell',c:command},verificationEvidence:evidence,shellExecution};
  const state={turn:5,generation:2,command,executedCommand,previous};
  assert.equal(verifiedHandoff(pending,state),pending);
  for(const change of [{generation:3},{turn:6},{executedCommand:command},{command:'node --test elsewhere'},
    {previous:{...previous,actionSource:'worker'}},{previous:{...previous,verificationEvidence:{outputSha256:'other'}}}])
    assert.equal(verifiedHandoff(pending,{...state,...change}),null);
  for(const change of [{exitCode:1},{invalidated:true},{pipefail:false},{timedOut:true},{sandbox:'host'},{blocked:true},
    {bufferExceeded:true},{workspaceReadOnly:true},{interrupted:true},{signal:'SIGTERM'}])
    assert.equal(verifiedHandoff(pending,{...state,previous:{...previous,shellExecution:{...shellExecution,...change}}}),null);
  for(const change of [{status:'unverified'},{counts:{passed:0,failed:0}},{source:'completion'},{statusScope:'compound'},
    {generation:1},{workspaceReadOnly:true},{counts:{passed:1,failed:1}}])
    assert.equal(verifiedHandoff({...pending,evidence:{...evidence,...change}},state),null);
});

import { milestoneView } from '../src/factory/agent-mode.js';
test('milestone prompts omit only the acknowledged pair and preserve the evidence objects',()=>{
  const command='node --test public.check.mjs', generation=3;
  const state={generation,command,number:2}, message={kind:'supervisor',milestone:2};
  const write={i:0,action:{a:'write_file'},observation:'written'};
  const check={i:1,actionSource:'factory-supervisor',action:{a:'shell',c:command},observation:'TAP report',
    verificationEvidence:{generation,command,status:'pass'},
    shellExecution:{generation,command,exitCode:0,sandbox:'docker:test'}};
  const submit={i:2,actionSource:'factory-supervisor',action:{a:'done'},doneAccepted:false,
    observation:"[project] Continue with the supervisor's next message."};
  const update={i:3,action:null,observation:'Previous passed, keep A and add B'};
  const sequence=[write,check,submit], before=structuredClone(sequence);
  const view=milestoneView();
  for(const m of [{kind:'supervisor'},{...message,kind:'review'},{...message,milestone:1},'pass'])
    assert.equal(view.remember(sequence,m,state),false);
  for(const t of [{actionSource:'worker'},{controllerStop:true},{contextUpdates:[{}]},{promptPrelude:'warning'},
    {verificationEvidence:{...check.verificationEvidence,status:'fail'}},
    {shellExecution:{...check.shellExecution,invalidated:true}}])
    assert.equal(view.remember([write,{...check,...t},submit],message,state),false);
  for(const t of [{observation:'check failed'},{doneAccepted:true},{contractAssertion:{}},{actionSource:'worker'}])
    assert.equal(view.remember([write,check,{...submit,...t}],message,state),false);
  assert.equal(view.remember(sequence,message,{...state,generation:5}),false);
  assert.deepEqual(view.project(sequence),before);
  assert.equal(view.remember(sequence,message,state),true);
  assert.deepEqual(view.project([...sequence,update]),[write,update]);
  assert.deepEqual(sequence,before);
  assert.deepEqual(view.project(structuredClone(sequence)),before);
  check.observation+=' New evidence';
  assert.ok(view.project(sequence).includes(check));
});

test('the adaptive menu carries a pending edit receipt, subject to the legal action set',async t=>{
  const legal=['write_file','read_file','shell','done','confirm_edit','replace'];
  const opts={mode:'adaptive',turn:3,stagedWrite:'write_file',pendingConfirmation:true};
  assert.deepEqual(selectNativeTools(legal,opts),['write_file','read_file','confirm_edit','replace']);
  const restricted=legal.slice(0,4);
  assert.ok(!selectNativeTools(restricted,opts).includes('confirm_edit'));
  assert.deepEqual(selectNativeTools(legal,{...opts,retry:true}),legal);
  assert.deepEqual(selectNativeTools(legal,{...opts,mode:'focused'}),legal);
  const workspace=temporary(t);
  const before='export function report(xs) { const out = [...xs]; out.sort(); return out; }\n';
  const after='export function report(xs) { const out = [...xs]; return out; }\nfunction cli() { console.log("ready"); }\n';
  fs.writeFileSync(path.join(workspace,'source.mjs'),before);
  const model=native(), menus=[];
  t.after(()=>model.close());
  model.complete=async(prompt,opts)=>{
    menus.push(opts.qwen4Native?.verbs);
    let action=menus.length===1 ? {a:'write_file',p:'source.mjs',content:after} : {a:'done',summary:'Updated.'};
    if(menus.length===2){
      const receipt=prompt.match(/\{"a":"confirm_edit","id":"[a-f0-9]+"\}/)?.[0];
      assert.ok(receipt);
      assert.equal(fs.readFileSync(path.join(workspace,'source.mjs'),'utf8'),before);
      action=JSON.parse(receipt);
    }
    return {content:JSON.stringify(action),tokens:5,stoppedEos:true,timings:{}};
  };
  const result=await runAgent({workspace,model,task:'Update source.mjs.',maxTurns:3,
    factoryAgentMode:'adaptive',grounding:false,useGrammar:true,shellSandbox:'host',promptTrajectory:'extension',
    preGate:false,completionAudit:false,progressAwareness:false,regressionGuard:false,
    autoVerifyBlindEdits:0,autoVerifyProbes:0,autoVerifyStaleTurns:0});
  assert.ok(!menus[0].includes('confirm_edit'));
  assert.ok(menus[1].includes('confirm_edit'));
  assert.equal(result.turns[1].editConfirmation?.a,'confirm_edit');
  assert.equal(result.turns[1].editApplied,true);
  assert.equal(fs.readFileSync(path.join(workspace,'source.mjs'),'utf8'),after);
});

test('rolling supervisor reminders restore all earlier clauses when the prefix leaves context',async()=>{
  const {frameInjection}=await import('../src/logic/attendant.js');
  const view=milestoneView(),cache=new Map(),changes=[];
  const all=['keep 1.00\nincluding trailing zeroes','sort by title','keep the corrected name'];
  const updates=all.map((_,i)=>{
    const items=all.slice(0,i+1);
    const msg={kind:'supervisor',milestone:i+1,text:['Progress', ...items.map((s,n)=> (n+1)+'. '+s),'End'].join('\n')};
    const turn={i:4*i+3,action:null,observation:frameInjection(msg)};
    view.recordUpdate(turn,msg,items);
    turn.observation+='\nExtra instruction '+i;
    cache.set(turn.i,'stale');
    return turn;
  });
  const original=structuredClone(updates);
  const project=list=>view.concise(list,cache,x=>changes.push(x));
  assert.deepEqual(project(updates).map(x=>x.observation.split('Progress\n')[1]),
    all.map((s,i)=>(i+1)+'. '+s+'\nEnd\nExtra instruction '+i));
  assert.deepEqual(updates,original);
  assert.deepEqual([...cache.keys()],[3]);
  cache.set(7,'abbreviated');
  assert.equal(project(updates.slice(1))[0].observation,original[1].observation);
  assert.equal(cache.has(7),false);
  assert.equal(project(updates.slice(2))[0].observation,original[2].observation);
  assert.deepEqual(changes.map(x=>[x.number,!!x.omitted]),[[2,true],[3,true],[2,false],[3,false]]);
  const copy=structuredClone(updates);
  assert.deepEqual(project(copy),original);
  assert.equal(project([copy[0],updates[1]])[1].observation,original[1].observation);
  updates[0].observation='not the same text';
  assert.equal(project(updates)[1].observation,original[1].observation);
  assert.equal(project([updates[0],updates[2]])[1].observation,original[2].observation);
});

test('a standalone native task keeps the stable system and tool prefix ahead of its own assignment', async t => {
  const workspace = temporary(t);
  const requests = [];
  for (const label of ['citrine', 'magenta']) {
    const model = native();
    t.after(() => model.close());
    model.complete = async (input, options) => {
      const opts = options.qwen4Native;
      assert.equal(opts.sharedMenu, true);
      const withMenu = { ...opts, menu:'Official schema' };
      requests.push(JSON.parse(model.buildRequest(input, { qwen4Native:withMenu }).body));
      return {content:JSON.stringify({a:'done', summary:'Ready'}),tokens:5,stoppedEos:true,timings:{}};
    };
    await runAgent({workspace,model,task:'Explain the name '+label+'.',maxTurns:1,
      grounding:false,useGrammar:true,shellSandbox:'host',promptTrajectory:'extension',
      preGate:false,completionAudit:false,progressAwareness:false,regressionGuard:false});
  }
  assert.equal(requests.length, 2);
  const [first, second] = requests;
  assert.deepEqual(first.tools, second.tools);
  assert.deepEqual(first.messages[0], second.messages[0]);
  assert.equal(first.messages[0].role, 'system');
  assert.match(first.messages[0].content, /Official schema$/);
  for (const [r,expected,other] of [[first,'citrine','magenta'],[second,'magenta','citrine']]) {
    assert.ok(r.messages.some(m => m.role === 'user' && m.content.includes(expected)));
    assert.ok(r.messages.every(m => m.role !== 'system' || !m.content.includes(expected)));
    assert.ok(!JSON.stringify(r).includes(other));
  }
});
