import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { verificationStyleContext } from '../src/completion-audit.js';
import { runAgent } from '../src/agent.js';

test('verification context supplies actual bounded test style for the configured runner', () => {
  const source = 'import unittest\nclass PublicTests(unittest.TestCase):\n    def test_empty(self):\n        self.assertEqual([], [])\n';
  const text = verificationStyleContext({command: 'python3 -m unittest discover -v', originals: [
    ['other.test.js', 'test("x", () => {});'], ['test_public.py', source], ['test_large.py', 'x'.repeat(5000)],
  ]});
  assert.ok(text.includes(source));
  assert.match(text, /test_public.py/);
  assert.match(text, /grants no permission to change/);
  assert.doesNotMatch(text, /other.test.js|test_large.py/);
  assert.ok(text.length < 2600);
  assert.match(verificationStyleContext({command: 'go test ./...'}), /Read an existing project test/);
  assert.equal(verificationStyleContext({}), '');
});

test('real post-green prompt delivers the supplied test example and a no-difference review permits DONE', async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'bantam-verification-context-'));
  t.after(() => fs.rmSync(workspace, {recursive: true, force: true}));
  fs.writeFileSync(path.join(workspace, 'items.js'), 'export const pending = true;\n');
  const source = 'import test from "node:test";\nimport assert from "node:assert/strict";\ntest("BASELINE_DISCOVERY", () => assert.deepEqual([], []));\n';
  fs.writeFileSync(path.join(workspace, 'public.test.js'), source);
  const actions = [
    {a: 'write_file', p: 'items.js', content: 'export function collect(items) { if (!Array.isArray(items)) throw Error("items"); return [...items]; }\n'},
    {a: 'shell', c: 'node --test'}, {a: 'done', summary: 'Implemented and verified.'},
  ];
  const prompts = [];
  const result = await runAgent({workspace,
    task: 'Implement exported function collect(items) in items.js. Reject invalid items; empty arrays return a detached empty array. Preserve public.test.js. Run node --test.',
    model: {assistantPrefill: '', async complete(prompt) {
      if (prompt.includes('You are a source-code state-machine auditor.')) return {content: JSON.stringify({findings: [{
        entrypoint: 'collect', requirement: 'empty arrays return an empty array', location: 'items.js:collect',
        fixture: 'collect([])', expected: '[]', predicted: '[]',
        contrast: {observable: 'return value', expectedJson: '[]', predictedJson: '[]'},
      }], note: ''}), tokens: 100};
      prompts.push(prompt);
      assert.ok(actions.length, 'no manufactured audit recovery loop');
      return {content: JSON.stringify(actions.shift()), tokens: 10};
    }},
    maxTurns: 4, interactive: false, grounding: false, useGrammar: false,
    shellSandbox: 'host', shellProcessRunner: async () => ({code: 0, stdout: 'TAP version 13\nok 1 - BASELINE_DISCOVERY\n1..1\n# tests 1\n# pass 1\n# fail 0\n', stderr: ''}),
    verificationScript: 'node --test', completionAudit: true, contractStateAudit: 'auto',
    contractAssertionStation: 'off', stateAudit: 'off', diagnoseStuckTests: false,
    testFocus: false, regressionGuard: false, autoVerifyBlindEdits: 0, autoVerifyProbes: 0, autoVerifyStaleTurns: 0,
  });
  assert.equal(result.reachedDone, true);
  const postGreen = prompts.find(prompt => prompt.includes('[verification context]'));
  assert.ok(postGreen);
  assert.ok(postGreen.includes(source));
  assert.match(postGreen, /one small executable check at a time/);
  assert.doesNotMatch(postGreen, /every explicitly named input class or edge case through every/);
  assert.equal(fs.readFileSync(path.join(workspace, 'public.test.js'), 'utf8'), source);
});
