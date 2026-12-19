import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import vm from 'node:vm';
import {SHOWCASE_STATIC_FILES} from '../scripts/factory-showcase-page.mjs';
const root=new URL('../site/examples/arcade/',import.meta.url);
const read=file=>fs.readFileSync(new URL(file,root));
const json=file=>JSON.parse(read(file));
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const data=json('builds.json');

test('playable comparison files match recorded deliveries, prompts and measured token usage',()=>{
  assert.equal(data.taskSha256,sha(data.sharedBrief));
  const ids=new Set();
  for(const row of data.comparisons){
    assert.ok(!ids.has(row.id));ids.add(row.id);
    const record=json(row.record),bytes=read(row.file);
    assert.equal(record.artifact.sha256,sha(bytes));assert.equal(record.artifact.bytes,bytes.length);
    assert.equal(record.prompt,data.sharedBrief);assert.equal(record.wallMs,row.wallMs);
    assert.ok(record.actions.length>0);assert.equal(typeof record.finalResponse,'string');
    if(record.processCompleted)assert.ok(record.finalResponse.length>0);
    else {
      assert.equal(row.processCompleted,false);
      assert.equal(record.usage.complete,false,'an interrupted request may have unreported tokens');
      assert.match(row.result,/timed out|incomplete/i);
    }
    assert.equal(record.usage.outputTokens,row.usage.outputTokens);
    const maxInput=record.usage.maxRequestInputTokens??Math.max(...record.usage.calls.map(c=>c.usage.inputTokens));
    assert.ok(maxInput>0&&maxInput<=272000);
    assert.equal(record.usage.calls.reduce((sum,c)=>sum+c.usage.outputTokens,0),record.usage.outputTokens);
    assert.equal(record.usage.inputTokens-record.usage.cacheHitTokens,row.usage.freshInputTokens);
    assert.equal(record.usage.cacheHitTokens,row.usage.cacheHitTokens);
    assert.equal(record.usage.inputTokens,row.usage.inputTokens);
    for(const file of [row.file,row.record])assert.ok(SHOWCASE_STATIC_FILES.includes('examples/arcade/'+file));
    for(const match of bytes.toString().matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi))new vm.Script(match[1]);
    for(const action of record.actions){assert.ok(action.observation===null||typeof action.observation==='string');assert.ok(!Object.hasOwn(action,'reasoning'));}
    // The export uses a generic runner path. Reject any local account.
    assert.doesNotMatch(JSON.stringify(record),/"rawUsage"|"threadId"|"rawOutput"|\/(?:home|Users)\/(?!runner(?:\/|["\s]|$))[^/\s"\\]+/);
  }
  for(const key of ['left','right'])assert.ok(ids.has(data.defaults[key]));
  assert.match(data.usageNote,/Prefix-cache tokens are included in total input/);
  assert.doesNotMatch(read('index.html').toString()+read('builds.json').toString(), /API equivalent|apiEquivalent|token-price estimate|actualCostUsd/);
});

test('the saved native Astra baseline passed desktop and phone playtests',()=>{
  for(const file of ['astra-cli.json']){
    const record=json(file);assert.equal(record.processCompleted,true);
    assert.deepEqual(record.playtest.errors,[]);
    for(const check of ['gravity_visible','move_visible','hold_visible','hard_drop_scores','pause_freezes_board','resume_gravity','restart_resets_score','game_over_visible'])assert.equal(record.playtest.checks[check],true,file+': '+check);
    for(const width of [320,390]){const check=record.playtest.viewports.find(v=>v.width===width);assert.equal(check.overflow,false);assert.equal(check.touch_drop_scores,true);}
  }
});

test('the current factory build and prefix-cache reuse match the retained records',()=>{
  const current=json(data.versions.at(-1).record),previous=json('astra-cli.json');
  assert.equal(current.playtest.pass,true);assert.deepEqual(current.playtest.errors,[]);
  assert.deepEqual(current.playtest.externalRequests,[]);
  assert.ok(Object.values(current.playtest.checks).every(v=>v===true));
  for(const width of [320,390]){
    const view=current.playtest.viewports.find(v=>v.width===width);
    assert.equal(view.horizontalOverflow,false);assert.equal(view.touchMovesPiece,true);
    assert.ok(view.controlsBottom<=view.screenHeight);
  }
  assert.equal(current.prompt,previous.prompt);
  assert.equal(data.contextReuse.percentCached,
    Math.round(100*current.usage.cacheHitTokens/current.usage.inputTokens));
});

test('each featured model opens its own recorded artifact and the latest factory build is the default',()=>{
  assert.deepEqual(data.featured.map(r=>r.id),['astra-factory-refresh','astra-cli','local-27b']);
  assert.equal(data.defaultBuild,data.versions.at(-1).id);
  for(const row of data.featured){
    const record=json(row.record),artifact=record.artifact??record.file;
    assert.equal(sha(read(row.file)),artifact.sha256);
    assert.equal(row.wallMs,record.wallMs??record.durationMs);
    assert.equal(row.actionCount,record.actions.length);
    assert.equal(row.prompt,(record.prompt??record.request).split('\n\n')[0]);
    assert.equal(row.recordedAt,record.startedAt);
  }
  assert.equal(data.baseline.reused,true);
  assert.equal(sha(read(data.baseline.record)),data.baseline.recordSha256);
  const context={window:{},document:{getElementById:()=>null}};
  vm.runInNewContext(fs.readFileSync(new URL('../site/demos.js',import.meta.url),'utf8'),context);
  const current=json(data.versions.at(-1).record),job=context.window.JOB_DEMOS[0];
  assert.equal(job.demo.steps[0].prompt,current.prompt.split('\n\n')[0]);
  assert.match(job.demo.title,/Astra · BANTAM FACTORY/);
  assert.ok(job.link.endsWith('arcade/index.html?build='+data.defaultBuild));
  assert.match(fs.readFileSync(new URL('../site/index.html',import.meta.url),'utf8'),/id="job-open" href="assets\/showcase\/examples\/arcade\/index.html\?build=astra-factory-refresh"/);
});
