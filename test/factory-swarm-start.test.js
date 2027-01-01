import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runFactoryCommand } from '../src/factory-cli.js';
import { readSwarmPlanning, startLocalSwarm } from '../src/factory/swarm-start.js';
import { enableReuseGuidance } from './helpers/reuse-guidance.js';
import { briefRouting, scopedRequirements, splitBrief } from '../src/factory/swarm-brief.js';
import { readSwarmPlan } from '../src/factory/swarm-cell.js';
import { FactoryStore } from '../src/factory/store.js';

const task='Build a toolkit. Export alpha(). Export beta(). Keep the values immutable.';
test('scoped briefs preserve the exact original clauses and always share unclaimed text',()=>{
  const parts=splitBrief(task);
  assert.equal(parts.join(''),task);
  const modules=[{id:'alpha',sections:[2]},{id:'beta',sections:[3]}];
  const routing=briefRouting(parts,{shared:[1],modules});
  const plan={modules,requirements:task,routing};
  assert.equal(scopedRequirements(plan)('alpha'),'Build a toolkit. Export alpha(). Keep the values immutable.');
  assert.throws(()=>scopedRequirements({...plan,requirements:'different'}),/routing/);
  assert.throws(()=>briefRouting(parts,{shared:[0],modules}),/numbered/);
  assert.throws(()=>briefRouting(parts,{shared:[1],modules:[{id:'a',sections:[5]}]}),/numbered/);
});

function setup(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'bantam-onboard-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const logs=[],work=[],checks=[];
  const worker={model:'Qwen4-35B-A3B-Heretic',slots:2,contextTokens:8192,async generate(opts) {
    logs.push(opts);
    const body=opts.responseSchema.name==='derive_expectations'
      ? {result_1:JSON.parse(opts.messages[1].content).id==='release'?'3+3':'3'}
      : opts.responseSchema.name==='review_example'
      ? { verdict: 'accept', reason: 'Directly specified', replacement:'' }
      : opts.responseSchema.name==='integration'
      ? {script:'assert.equal(api.alpha.alpha() + api.beta.beta(), 6);'}
      : { shared:[1], sharedExample:{input:"alpha and beta",operation:"sum",expected:"6"}, modules:['alpha','beta'].map((id,i)=>({id,dependsOn:[],sections:[i+2],
        brief:'Build '+id,handoff:id+'()',handoffExample:'assert.equal(api.'+id+'(), 3);'})) };
    return {finish:'stop',content:JSON.stringify(body),usage:{prompt_tokens:200,completion_tokens:81}};
  }};
  const runAgentOwner=async options=>{
    work.push(options);
    return {source:'export const '+options.id+' = () => 3;',cell:{status:'released'}};
  };
  const verifier=async (dir,cmd,timeout,opts)=>{
    const check=fs.readFileSync(opts.readOnlyHostFiles[0],'utf8');
    checks.push(check);
    const pass=!check.includes('fail-private');
    return {pass,status:pass?'pass':'fail',detail:'test'};
  };
  const opts={root,worker,runAgentOwner,task,dispatchers:1,verifier};
  return {root,logs,work,checks,opts};
}

test("a watcher joins during planning, sees example review and follows the same job into release", async t => {
  const { root, opts } = setup(t);
  const jobId = "planning-watch", report = [];
  const command = ["factory", "swarm", "watch", jobId, "--factory-home", root];
  const acceptanceFile = path.join(root, "accept.mjs");
  fs.writeFileSync(acceptanceFile, "private-acceptance");
  const generate = opts.worker.generate;
  const ctl = new AbortController();
  t.after(() => ctl.abort());
  let watcher;
  opts.worker.generate = async request => {
    const view = readSwarmPlanning(root, jobId);
    assert.equal(view.slots, 2);
    assert.ok(!JSON.stringify(view).includes("private-acceptance"));
    if (!watcher) {
      assert.equal(view.phase, "Planning");
      const stdout = { write: line => report.push(JSON.parse(line)) };
      watcher = runFactoryCommand([...command, "--interval", "5", "--json"], { stdout, signal: ctl.signal });
      assert.equal(report[0].status, "planning");
      assert.equal(report[0].sequence, 0);
      assert.equal(report[0].terminal, false);
      assert.deepEqual(new FactoryStore(root).list(), []);
    } else {
      assert.equal(view.phase, "Reviewing examples");
      const stdout = { isTTY: true, text: "", write(s) { this.text += s; } };
      assert.equal(await runFactoryCommand([...command, "--once"], { stdout, env: { NO_COLOR: "1" } }), 0);
      assert.match(stdout.text, /REVIEWING EXAMPLES/);
      assert.doesNotMatch(stdout.text, /private-acceptance|Export alpha|\x1b/);
    }
    return generate(request);
  };
  const result = await startLocalSwarm({ ...opts, jobId, acceptanceFile });
  assert.equal(result.status, "released");
  assert.equal(await watcher, 0);
  assert.equal(report.at(-1).condition, "released");
  assert.ok(report.at(-1).sequence > 0);
  assert.equal(readSwarmPlanning(root, jobId), null);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, "plans", jobId, "planning.json"))), result.planning);
});

test("an interrupted planner leaves no live marker, route or release", async t => {
  const { root, opts } = setup(t);
  const jobId = "interrupted";
  opts.worker.generate = async () => {
    assert.equal(readSwarmPlanning(root, jobId).phase, "Planning");
    throw Error("deliberate planning failure");
  };
  await assert.rejects(startLocalSwarm({ ...opts, jobId }), /deliberate planning failure/);
  assert.equal(readSwarmPlanning(root, jobId), null);
  assert.deepEqual(new FactoryStore(root).list(), []);
  const file = path.join(root, "plans", jobId, "planning.json");
  fs.writeFileSync(file, JSON.stringify({ pending: { pid: -1, started: Date.now(), phase: "Planning" } }));
  assert.equal(readSwarmPlanning(root, jobId), null);
  assert.equal(readSwarmPlanning(root, "../" + jobId), null);
});

test("a lower slot limit also applies to example reviews before owners start", async t => {
  const { opts, logs } = setup(t);
  const generate = opts.worker.generate;
  let active = 0, peak = 0;
  opts.worker.generate = async request => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    try { return await generate(request); }
    finally { active--; }
  };
  const result = await startLocalSwarm({ ...opts, slots: 1, jobId: "limited" });
  assert.equal(result.status, "completed-unverified");
  assert.equal(logs.length, 5);
  assert.equal(result.slots, 1);
  assert.equal(peak, 1);
});

test('a clean project with only model-supplied tests produces a preview and never a job release',async t=>{
  const {root,logs,work,checks,opts}=setup(t);
  const result=await startLocalSwarm({...opts,jobId:'fresh'});
  assert.equal(result.status,'completed-unverified');
  assert.equal(result.planning.calls.length,5);
  for (const call of logs.slice(2)) assert.ok(JSON.parse(call.messages[1].content).script);
  assert.equal(fs.existsSync(path.join(result.candidate,'beta.mjs')),true);
  assert.equal(logs[1].responseSchema.name,'integration');
  assert.doesNotMatch(JSON.stringify(logs[1].messages),/api.alpha.alpha\(/);
  assert.equal(work.length,2);
  // Both independent owners can start first. Match clauses to the
  // assigned module, including positive and negative checks for each.
  assert.deepEqual(work.map(owner => owner.id).sort(), ['alpha', 'beta']);
  for (const owner of work) {
    assert.match(owner.publicCheck, /public handoff/);
    assert.match(owner.task, /Keep the values immutable/);
    assert.match(owner.task, owner.id === 'alpha' ? /Export alpha/ : /Export beta/);
    assert.doesNotMatch(owner.task, owner.id === 'alpha' ? /Export beta/ : /Export alpha/);
  }
  assert.equal(checks.length,3);
  assert.match(checks.at(-1),/api.alpha.alpha/);
  assert.equal(new FactoryStore(root).load('fresh').at(-1).type,'job.completed');
  assert.equal(readSwarmPlan(result.plan).generatedChecks,true);
  await assert.rejects(startLocalSwarm({...opts,jobId:'fresh'}),/exists/);
});

test('a supplied private check stays out of the plan prompts and can veto the build',async t=>{
  const {root,logs,work,opts}=setup(t);
  for(const name of ['alpha','beta','release'])fs.writeFileSync(path.join(root,name+'.check.mjs'),name+'-fixture');
  const file=path.join(root,'accept.mjs');
  fs.writeFileSync(file,'fail-private');
  const result=await startLocalSwarm({...opts,jobId:'run',checksDir:root,acceptanceFile:file});
  assert.equal(result.status,'held');
  assert.equal(result.candidate,null);
  assert.equal(logs[0].thinking,0);
  assert.doesNotMatch(JSON.stringify(logs),/fail-private|release-fixture|alpha-fixture/);
  assert.doesNotMatch(JSON.stringify(work),/fail-private|release-fixture/);
  fs.writeFileSync(file,'pass-private');
  const passed=await startLocalSwarm({...opts,jobId:'pass',checksDir:root,acceptanceFile:file});
  assert.equal(passed.status,'released');
  assert.equal(passed.acceptance.pass,true);
});

test('swarm start rejects incompatible options before calling the local model',async t=>{
  const {root}=setup(t);
  for (const args of [['--slots'],['--think','maybe'],['--codex'],['--brief-file','x'],['--model','x'],['--job-id','../x']]) {
    const sink={write(){}};
    assert.equal(await runFactoryCommand(['factory','swarm','start','code','--factory-home',root,...args],{cwd:root,stdout:sink,stderr:sink}),2);
  }
});

import { proposeSwarmPlan } from '../src/factory/swarm-cell.js';

test('a wide local plan covers 48 exact ids, keeps checks private and resolves cross-group imports', async t=>{
  enableReuseGuidance(t);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bantam-wide-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const ids=Array.from({length:48},(_,i)=>'metric-'+String(i).padStart(2,'0'));
  for (const id of [...ids,'release']) fs.writeFileSync(path.join(dir,id+'.check.mjs'),'private-'+id);
  let active=0, peak=0, calls=0, cycle=false;
  const worker={model:'Qwen4-35B-A3B-Heretic',slots:3,contextTokens:6144,async generate({responseSchema,messages}) {
    assert.equal(responseSchema.name,'plan_group');
    assert.match(messages[0].content,/built-ins/);
    assert.doesNotMatch(JSON.stringify(messages),/private-|bantam-wide-/);
    const keys=responseSchema.schema.properties.owners.required;
    calls++; peak=Math.max(peak,++active);
    await new Promise(resolve=>setImmediate(resolve));
    active--;
    const owners=Object.fromEntries(keys.map(id=>[id,{brief:'Supply '+id,handoff:'measure(events)',
      dependsOn:id===ids.at(-1)?[ids[0]]:cycle&&id===ids[0]?[ids.at(-1)]:[],sections:[2]}]));
    return {finish:'stop',content:JSON.stringify({shared:[1],owners})};
  }};
  const options={task:'Build metrics. Export measure(events). Preserve inputs.',checksDir:dir,
    scopeBrief:true,groupPlanning:true,thinkMode:'auto',worker};
  const plan=await proposeSwarmPlan(options);
  assert.equal(peak,3);
  assert.equal(calls,6);
  assert.deepEqual(plan.modules.map(m=>m.id),ids);
  assert.deepEqual(plan.modules.at(-1).dependsOn,[ids[0]]);
  assert.match(scopedRequirements(plan)(ids[0]),/Preserve inputs/);
  cycle=true;
  await assert.rejects(proposeSwarmPlan(options),/cycle|cyclic/i);
  fs.writeFileSync(path.join(dir,'another.check.mjs'),'private');
  await assert.rejects(proposeSwarmPlan(options),/49.*48/);
  assert.equal(calls,12);
});

import { alignCallableHandoffs } from '../src/factory/checked-contracts.js';
test('callable return correction requires operator words and direct public use, never a private hint',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bantam-checked-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const test=path.join(dir,'worker.check.mjs'), releaseTest=path.join(dir,'release.check.mjs');
  const requirements='Create a library. make(capacity) returns submit(request).';
  const code='import { make as open } from "./worker.mjs"; const next = open(593); assert.equal(next("example-value"),"ok");';
  const build=()=>({requirements,modules:[{id:'worker',handoff:'make() returns {submit}',brief:'A public task\nPublic interface: bad',test}],releaseTest});
  fs.writeFileSync(test,code);
  fs.writeFileSync(releaseTest,code);
  assert.deepEqual(alignCallableHandoffs(build()),[]);
  fs.writeFileSync(releaseTest,'hidden');
  const plan=build();
  assert.equal(alignCallableHandoffs(plan).length,1);
  assert.match(plan.modules[0].handoff,/invoked directly/);
  assert.doesNotMatch(JSON.stringify(plan),/593|example-value|hidden|bad/);
  assert.deepEqual(alignCallableHandoffs({...build(),requirements:'Create a library.'}),[]);
  fs.writeFileSync(test,code.replace('next("example-value")','next.submit("example-value")'));
  assert.deepEqual(alignCallableHandoffs(build()),[]);
});

test('direct assignments preserve original per-file lines, common text and independent acceptance',async t=>{
  const {root,logs,work,opts}=setup(t);
  for (const name of ['alpha','beta','release'])fs.writeFileSync(path.join(root,name+'.check.mjs'),name+'-fixture');
  const file=path.join(root,'accept.mjs');
  fs.writeFileSync(file,'fail-private');
  const requirements='Shared rule.\r\nalpha.mjs: Export alpha(). Keep alpha intact.\r\nbeta.mjs has its own side.\nalpha.mjs and beta.mjs return numbers.\nOther rules apply.';
  const args={...opts,independent:true,checksDir:root,task:requirements,acceptanceFile:file};
  const result=await startLocalSwarm({...args,jobId:'direct'});
  assert.equal(result.status,'held');
  assert.equal(result.planning.independent,true);
  assert.equal(result.planning.model,null);
  assert.equal(logs.length,0);
  assert.equal(work.length,2);
  const brief=id=>work.find(w=>w.id===id).task;
  assert.match(brief('alpha'),/Keep alpha intact/);
  assert.doesNotMatch(brief('beta'),/Keep alpha intact/);
  assert.doesNotMatch(brief('alpha'),/has its own side/);
  assert.match(brief('beta'),/has its own side/);
  for (const w of work) {
    assert.match(w.task,/Shared rule/);
    assert.match(w.task,/alpha\.mjs and beta\.mjs return numbers/);
    assert.match(w.task,/Other rules apply/);
    assert.doesNotMatch(w.task,/built-ins/);
    assert.doesNotMatch(w.task,/fail-private|release-fixture/);
  }
  assert.equal(JSON.parse(fs.readFileSync(result.plan,'utf8')).routing.parts.join(''),requirements);
  fs.writeFileSync(file,'pass-private');
  assert.equal((await startLocalSwarm({...args,jobId:'changed'})).status,'released');
  await assert.rejects(startLocalSwarm({...args,task:'missing.mjs: export x',jobId:'missing'}),/no operator check/);
  await assert.rejects(startLocalSwarm({...args,scopeBrief:false,jobId:'wide'}),/independent/);
  await assert.rejects(startLocalSwarm({...opts,independent:true}),/checks-dir/);
});

test("the independent switch reaches start validation through the CLI", async t=>{
  const {root}=setup(t);
  const input=path.join(root,"brief.txt");
  fs.writeFileSync(input," ");
  let log="";
  const sink={write(v){log+=v;}};
  const rc=await runFactoryCommand(["factory","swarm","start","--factory-home",root,
    "--independent","--brief-file",input,"--checks-dir",root,"--reuse-check",
    "--compact-history","--batch-public-checks","--follow-ups","changes.json"],
    {cwd:root,stdout:sink,stderr:sink});
  assert.equal(rc,2);
  assert.match(log,/provide a public project brief/);
});
