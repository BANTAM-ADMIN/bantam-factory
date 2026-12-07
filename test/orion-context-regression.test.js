import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runAgent } from '../src/agent.js';
import { runContractStateAudit, formatContractStateAudit } from '../src/contract-state-audit.js';
import { pendingContractAudit } from '../src/contract-audit-recovery.js';
import { composeInstructionGuards } from '../src/instruction-guard.js';
import { extractImmutable } from '../src/logic/self-check.js';
import { ContractArbitrationPin } from '../src/logic/contract-arbitration.js';

test('empty structured reviews, including a limit-length optional note, create no recovery obligation', async () => {
  for (const note of ['', 'x'.repeat(300)]) {
    const audit = await runContractStateAudit({
      task: 'Implement exported function collect(items). Reject invalid items; empty arrays are valid.',
      documents: [], sources: [], generation: 1,
      model: { complete: async () => ({ content: JSON.stringify({findings: [], note}), tokens: 20 }) },
    });
    assert.equal(audit.status, 'report');
    const turns = [{contractStateAudit: audit}];
    assert.equal(pendingContractAudit(turns, {generation: 1, configuredCommand: 'npm test'}), null);
    assert.match(formatContractStateAudit(audit), /no correctness evidence/);
    assert.doesNotMatch(formatContractStateAudit(audit), /Next: assert|Check these hypotheses/);
    const older = {contractStateAudit: {focus: 'collection-preconditions', status: 'report',
      promptSha256: 'old', report: 'A genuine prior hypothesis requires a check.'}};
    assert.ok(pendingContractAudit([older, ...turns], {generation: 1, configuredCommand: 'npm test'}),
      'an empty review cannot discharge an older unresolved finding');
  }
});

test('green project verification and an empty review allow the ordinary DONE path', async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'bantam-empty-audit-'));
  t.after(() => fs.rmSync(workspace, {recursive: true, force: true}));
  fs.writeFileSync(path.join(workspace, 'items.js'), 'export const pending = true;\n');
  const actions = [
    {a: 'write_file', p: 'items.js', content: 'export function collect(items) { if (!Array.isArray(items)) throw Error("items"); return [...items]; }\n'},
    {a: 'shell', c: 'npm test'}, {a: 'done', summary: 'Implemented and verified.'},
  ];
  const prompts = [];
  const result = await runAgent({workspace,
    task: 'Implement exported function collect(items) in items.js. Reject invalid items; empty arrays are valid. Return a detached array in order. Run npm test.',
    model: {assistantPrefill: '', async complete(prompt) {
      if (prompt.includes('You are a source-code state-machine auditor.'))
        return {content: JSON.stringify({findings: [], note: 'x'.repeat(300)}), tokens: 20};
      prompts.push(prompt);
      assert.ok(actions.length, 'no empty-review recovery loop');
      return {content: JSON.stringify(actions.shift()), tokens: 1, stoppedEos: true};
    }},
    maxTurns: 4, interactive: false, grounding: false, useGrammar: false,
    shellSandbox: 'host', shellProcessRunner: async () => ({code: 0, stdout: 'TAP version 13\nok 1 - items\n1..1\n# tests 1\n# pass 1\n# fail 0\n', stderr: ''}),
    verificationScript: 'npm test', contractStateAudit: 'auto', completionAudit: false,
    contractAssertionStation: 'off', stateAudit: 'off', diagnoseStuckTests: false,
    testFocus: false, regressionGuard: false, autoVerifyBlindEdits: 0,
    autoVerifyProbes: 0, autoVerifyStaleTurns: 0,
  });
  assert.equal(result.reachedDone, true);
  assert.equal(result.metrics.contractStateAudits, 1);
  assert.ok(result.turns.some(turn => turn.verificationEvidence?.status === 'pass'));
  assert.ok(prompts.every(prompt => !prompt.includes('[contract-audit-recovery]')));
});

test('preserve a named file list protects supplied files while allowing separate new tests', t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'bantam-preserve-names-'));
  t.after(() => fs.rmSync(workspace, {recursive: true, force: true}));
  fs.writeFileSync(path.join(workspace, 'test_public.py'), '# supplied test\n');
  fs.writeFileSync(path.join(workspace, 'README.md'), '# contract\n');
  const guards = composeInstructionGuards({workspace,
    instruction: 'Preserve the existing test_public.py and README.md. Add focused tests in test_new.py.'});
  assert.equal(guards.editGuard('test_public.py'), 'instruction-forbidden');
  assert.equal(guards.editGuard('README.md'), 'instruction-forbidden');
  assert.equal(guards.editGuard('test_new.py'), null);
  assert.equal(guards.editGuard('module.py'), null);
  for (const instruction of ['Preserve behavior in module.py.', 'Preserve JSON output in result.json.',
    'Preserve the existing totals report and order normalization.'])
    assert.equal(extractImmutable(instruction).mode, 'none', instruction);
});

test('a refused assertion edit never gets contradictory arbitration permission', async t => {
  const pin = new ContractArbitrationPin();
  const edit = {a: 'replace', p: 'test_public.py', old: 'assert value == 1', new: 'assert value == 2'};
  pin.note({ranVerification: true, verificationRed: true});
  assert.equal(pin.note({action: edit, editAllowed: false}), null);
  assert.match(pin.note({action: edit, editAllowed: true}), /contract-arbitration/,
    'a refused edit must not consume the steer for a genuinely permitted edit');
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'bantam-scope-context-'));
  t.after(() => fs.rmSync(workspace, {recursive: true, force: true}));
  const original = 'assert value == 1\n';
  fs.writeFileSync(path.join(workspace, 'test_public.py'), original);
  const actions = [{a: 'shell', c: 'python3 -m unittest discover -v'}, edit,
    {a: 'read_file', p: 'test_public.py'}];
  const prompts = [];
  const result = await runAgent({workspace,
    task: 'Fix value.py. Preserve the existing test_public.py. Add focused tests for new behavior.',
    model: {assistantPrefill: '', async complete(prompt) {
      prompts.push(prompt); return {content: JSON.stringify(actions.shift()), tokens: 1, stoppedEos: true};
    }}, maxTurns: 3, interactive: false, useGrammar: false, grounding: false,
    shellSandbox: 'host', shellProcessRunner: async () => ({code: 1, stdout: '', stderr: 'Ran 1 test\nFAILED (failures=1)\n'}),
    verificationScript: 'python3 -m unittest discover -v', contractStateAudit: 'off',
    completionAudit: false, stateAudit: 'off', diagnoseStuckTests: false,
    testFocus: false, regressionGuard: false, autoVerifyBlindEdits: 0,
    autoVerifyProbes: 0, autoVerifyStaleTurns: 0,
  });
  assert.equal(fs.readFileSync(path.join(workspace, 'test_public.py'), 'utf8'), original);
  assert.match(result.turns[1].observation, /immutable/);
  assert.doesNotMatch(result.turns[1].observation, /contract-arbitration|fix the test to match/);
  for (const prompt of prompts) {
    const system = prompt.split('<|im_end|>')[0];
    assert.match(system, /\[instruction scope\]/);
    assert.match(system, /Keep these files unchanged: "test_public.py"/);
    assert.match(system, /separate permitted file/);
  }
});
