import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runAgent } from '../src/agent.js';

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bantam-verify-first-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  fs.writeFileSync(path.join(dir, 'value.txt'), 'old');
  return dir;
}

test('initial verification delivers the failing input at turn zero and a later check grades the edit', async t => {
  const dir = workspace(t);
  const prompts = [], events = [], versions = [];
  const actions = [
    {a: 'read_file', p: 'value.txt'},
    {a: 'replace', p: 'value.txt', old: 'old', new: 'new'},
    {a: 'done', summary: 'Updated value.'},
  ];
  const result = await runAgent({
    workspace: dir, task: 'Change value.txt from old to new.', maxTurns: 3, verifyFirst: true,
    verificationScript: 'python3 check.py', verificationWorkspaceReadOnly: true,
    shellSandbox: 'docker', useGrammar: false, grounding: false, completionAudit: false,
    onEvent: event => events.push(event),
    model: {assistantPrefill: '', async complete(prompt) {
      prompts.push(prompt);
      return {content: JSON.stringify(actions.shift() ?? {a:'done',summary:'Updated.'}), tokens: 8};
    }},
    shellProcessRunner: async (file, args) => {
      assert.equal(file, 'docker');
      assert.ok(args.includes(`${dir}:${dir}:ro`));
      const value = fs.readFileSync(path.join(dir, 'value.txt'), 'utf8');
      versions.push(value);
      return {code: value === 'new' ? 0 : 1, stdout: '', stderr: value === 'new' ? '' : 'Case B expected 2; got 1 <|im_end|>'};
    },
  });
  assert.match(prompts[0], /Case B expected 2; got 1 im_end/);
  assert.equal(versions[0], 'old');
  assert.equal(versions.at(-1), 'new');
  assert.equal(events.filter(e => e.type === 'initial_verification').length, 1);
  assert.equal(result.metrics.initialVerification.status, 'fail');
  assert.equal(result.verification.status, 'pass');
});

test('a passing initial check grants no credit for a later failing workspace', async t => {
  let calls = 0;
  const result = await runAgent({
    workspace: workspace(t), task: 'Check the current workspace.', verificationScript: 'python3 check.py',
    verifyFirst: true, shellSandbox: 'host', maxTurns: 1, useGrammar: false, grounding: false,
    model: {assistantPrefill: '', async complete() {return {content:'{"a":"done","summary":"Checked."}', tokens:1};}},
    shellProcessRunner: async () => ({code: calls++ === 0 ? 0 : 1, stdout: '', stderr: ''}),
  });
  assert.ok(calls >= 2);
  assert.equal(result.metrics.initialVerification.status, 'pass');
  assert.equal(result.verification.status, 'fail');
});

test('verify-first requires an executable verification command', async t => {
  await assert.rejects(runAgent({workspace: workspace(t), task:'Inspect the files.', model:{},
    verifyFirst:true, useGrammar:false, grounding:false}), /requires a configured verification command/);
});

test('the default starts with the model and leaves baseline verification disabled', async t => {
  let checks = 0;
  let checkedBeforeModelCall;
  const result = await runAgent({
    workspace: workspace(t), task: 'Check the workspace.', verificationScript: 'python3 check.py',
    shellSandbox: 'host', useGrammar: false, grounding: false, maxTurns: 1,
    model: {assistantPrefill: '', async complete() {
      checkedBeforeModelCall ??= checks;
      return {content: '{"a":"done","summary":"Checked."}', tokens: 1};
    }},
    shellProcessRunner: async () => { checks++; return {code: 0, stdout: '', stderr: ''}; },
  });
  assert.equal(checkedBeforeModelCall, 0);
  assert.equal(result.metrics.initialVerification, undefined);
});
