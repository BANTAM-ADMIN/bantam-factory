import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { parseTestCounts, parseTestFailures, formatFailingTestFocus, workspaceTestReader } from '../src/logic/test-focus.js';
import { runAgent } from '../src/agent.js';

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bantam-unittest feedback '));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  return root;
}
function run(root) {
  const result = spawnSync('python3', ['-B', '-m', 'unittest', 'discover', '-v'], {cwd: root, encoding: 'utf8'});
  assert.equal(result.error, undefined);
  return result;
}

test('real unittest failures, errors, skips and unexpected successes retain correct counts and test frames', t => {
  const root = workspace(t);
  fs.writeFileSync(path.join(root, 'helper.py'), 'def broken():\n    raise ValueError("runtime problem")\n');
  const source = `import unittest
from helper import broken
class Checks(unittest.TestCase):
    def test_pass(self): self.assertEqual(3, 3)
    def test_failure(self): self.assertEqual([3], [6])
    def test_error(self): broken()
    @unittest.skip('not applicable')
    def test_skip(self): pass
    @unittest.expectedFailure
    def test_expected_failure(self): self.assertEqual(3, 6)
    @unittest.expectedFailure
    def test_unexpected_success(self): self.assertEqual(3, 3)
`;
  fs.writeFileSync(path.join(root, 'test_checks.py'), source);
  const result = run(root);
  assert.equal(result.status, 1);
  assert.deepEqual(parseTestCounts(result.stderr), {passed: 1, failed: 3, total: 4});
  const failures = parseTestFailures(result.stderr);
  assert.equal(failures.length, 3);
  const error = failures.find(f => f.name.startsWith('test_error '));
  assert.equal(error.file, path.join(root, 'test_checks.py'), 'the test call, rather than helper.py, owns the test frame');
  assert.equal(error.line, 6);
  assert.match(error.message, /ValueError: runtime problem/);
  const failure = failures.find(f => f.name.startsWith('test_failure '));
  assert.equal(failure.line, 5);
  assert.equal(failure.actual, null, 'unittest operand order does not establish actual/expected semantics');
  assert.equal(failure.expected, null);
  assert.ok(failure.diff.some(line => line.startsWith('unittest: - ')));
  assert.ok(failure.diff.some(line => line.startsWith('unittest: + ')));
  const focus = formatFailingTestFocus(result.stderr, workspaceTestReader(root));
  assert.match(focus, /3 test\(s\) fail \(1 already pass\)/);
  assert.match(focus, /self.assertEqual\(\[3\], \[6\]\)/);
  assert.doesNotMatch(focus, /your code produced/);
});

test('unittest passing, empty and multiple-subtest outcomes do not fabricate passes or negative counts', t => {
  const root = workspace(t);
  assert.deepEqual(parseTestCounts(run(root).stderr), {passed: 0, failed: 0, total: 0});
  fs.writeFileSync(path.join(root, 'test_cases.py'), `import unittest
class Checks(unittest.TestCase):
    def test_ok(self): self.assertEqual(1, 1)
`);
  assert.deepEqual(parseTestCounts(run(root).stderr), {passed: 1, failed: 0, total: 1});
  fs.writeFileSync(path.join(root, 'test_cases.py'), `import unittest
class Checks(unittest.TestCase):
    def test_subtests(self):
        for value in (1, 2):
            with self.subTest(value=value): self.assertEqual(value, 3)
`);
  const result = run(root);
  assert.deepEqual(parseTestCounts(result.stderr), {passed: 0, failed: 1, total: 1});
  assert.equal(parseTestFailures(result.stderr).length, 2);
  assert.equal(parseTestCounts('Ran 2 tests in 0.1s\n\nOK (failures=1)'), null);
  assert.deepEqual(parseTestFailures('A log mentions FAIL: example (module.test)\nNo runner block here.'), []);
});

test('unittest failure reaches existing focused feedback and diagnostic context with fixture and provenance', async t => {
  const root = workspace(t);
  fs.writeFileSync(path.join(root, 'implementation.py'), 'def double(n):\n    return n\n');
  fs.writeFileSync(path.join(root, 'test_guarded.py'), `import unittest
from implementation import double
class Checks(unittest.TestCase):
    def setUp(self): self.sample = 3
    def test_double(self): self.assertEqual(double(self.sample), 6)
`);
  const execution = run(root);
  assert.equal(execution.status, 1);
  const actions = [{a: 'write_file', p: 'implementation.py', content: 'def double(n):\n    return n + 0\n'},
    {a: 'shell', c: 'python3 -m unittest discover -v'}];
  let diagnostic = '';
  const result = await runAgent({workspace: root, task: 'Make double(n) return n * 2. Preserve test_guarded.py.',
    model: {assistantPrefill: '', async complete(prompt) {
      if (prompt.includes('Diagnose this observed failing test')) {
        diagnostic = prompt;
        return {content: 'FIX: implementation.py double: return n * 2.\nCAUSE: returns its input unchanged.\nTRACE: sample=3 -> double(3)=3 -> expected 6.', tokens: 40};
      }
      assert.ok(actions.length);
      return {content: JSON.stringify(actions.shift()), tokens: 10};
    }},
    maxTurns: 2, grounding: false, useGrammar: false, interactive: false,
    shellSandbox: 'host', shellProcessRunner: async () => ({code: 1, stdout: '', stderr: execution.stderr}),
    verificationScript: 'python3 -m unittest discover -v', testFocus: true, diagnoseStuckTests: true, diagnoseAfter: 1,
    completionAudit: false, contractStateAudit: 'off', contractAssertionStation: 'off', stateAudit: 'off',
    regressionGuard: false, autoVerifyBlindEdits: 0, autoVerifyProbes: 0, autoVerifyStaleTurns: 0,
  });
  assert.ok(result.metrics.testFocusHints > 0);
  assert.ok(diagnostic, JSON.stringify({turns: result.turns.map(t => ({action: t.action, observation: t.observation})), metrics: result.metrics}));
  assert.match(diagnostic, /self.sample = 3/);
  assert.match(diagnostic, /self.assertEqual\(double\(self.sample\), 6\)/);
  assert.match(diagnostic, /Test provenance: protected/);
  assert.match(diagnostic, /CURRENT IMPLEMENTATION CONTEXT/);
  assert.equal(result.reachedDone, false);
});
