import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runAgent } from '../src/agent.js';
import { classifyInteractiveResult } from '../src/interactive-verdict.js';

test('a GPU recovery error before inference is a model error, not a zero-turn limit', async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'bantam-model-error-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const message = 'Local LLM is held for image recovery. Run :image recover before using it again.';
  const result = await runAgent({
    workspace, task: 'Hello', maxTurns: 60, interactive: true,
    grounding: false, useGrammar: false, shellSandbox: 'host',
    model: { assistantPrefill: '', async complete() { throw Error(message); } },
  });
  assert.equal(result.metrics.turns, 0);
  assert.equal(result.modelFailure.message, message);
  assert.equal(classifyInteractiveResult(result).kind, 'model_error');
  assert.equal(classifyInteractiveResult({ ...result, interrupted: true }).kind, 'interrupted');
  assert.equal(classifyInteractiveResult({ reachedDone: false, metrics: { turns: 60 } }).kind, 'paused');
});

test('exhausted malformed-action retries report invalid output instead of a zero-turn limit', async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'bantam-invalid-output-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  let calls = 0;
  const result = await runAgent({ workspace, task: 'Create a small HTML program.', maxTurns: 12, maxInvalidPerTurn: 1, interactive: true,
    grounding: false, useGrammar: false, shellSandbox: 'host',
    model: { assistantPrefill: '', async complete() { calls++; return { content: '{"a":"write_file","p":"broken.html","content":"unfinished', tokens: 100, stoppedLimit: true }; } } });
  assert.equal(calls, 2); assert.equal(result.metrics.turns, 0);
  assert.equal(result.controllerStop.kind, 'invalid-output'); assert.equal(result.controllerStop.attempts, 2);
  assert.equal(classifyInteractiveResult(result).kind, 'invalid_output');
  assert.equal(fs.existsSync(path.join(workspace, 'broken.html')), false);
});

for (const finish of ['done', 'respond']) {
  test('a failed inline assertion remains visible when a native lead uses ' + finish, async t => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'bantam-followup-check-'));
    t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
    fs.writeFileSync(path.join(workspace, 'pass.test.mjs'), "import assert from 'node:assert/strict'; assert.equal(1, 1);\n");
    const actions = [
      { a: 'shell', c: 'node --test pass.test.mjs' },
      { a: 'shell', c: `node -e "require('node:assert/strict').equal(5, 0)"` },
      finish === 'done' ? { a: 'done', summary: 'All passed.' } : { a: 'respond', text: 'All passed.' },
    ];
    let calls = 0;
    const result = await runAgent({
      workspace, task: 'Run the test suite and one supplemental inline assertion, then summarize.',
      interactive: true, grounding: false, useGrammar: true, maxTurns: 8, shellSandbox: 'host',
      model: { profile: { nativeTools: true }, assistantPrefill: '', nPredict: 8192, async complete() {
        return { content: JSON.stringify(actions[calls++]), tokens: 22 };
      } },
    });
    assert.equal(calls, 3);
    assert.equal(result.reachedDone, true);
    assert.equal(result.responded, finish === 'respond');
    assert.equal(result.turns[0].verificationEvidence.status, 'pass');
    assert.equal(result.turns[1].shellExecution.exitCode, 1);
    assert.match(result.turns[1].observation, /separate inline check failed/);
    const verdict = classifyInteractiveResult(result);
    assert.equal(verdict.kind, 'warning');
    const check = verdict.warnings.find(w => w.gate === 'followup_check');
    assert.equal(verdict.summary, check.message);
    assert.match(verdict.summary, /turn 1.*turn 2.*code 1/);
    assert.doesNotMatch(verdict.summary, /All passed/);
    assert.equal(result.summary, 'All passed.');
  });
}
