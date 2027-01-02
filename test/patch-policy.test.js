import assert from "node:assert/strict";
import test from "node:test";

import { PATCH_ACTION_FEATURE, actionDefinition } from "../src/action-protocol.js";
import { decidePatchAction } from "../src/patch-policy.js";

test("broad module migrations expose the guarded atomic patch action", () => {
  const decision = decidePatchAction(
    "Complete the normalization migration across every module in src/adapters.",
    "auto",
  );

  assert.deepEqual(decision, {
    mode: "auto",
    enabled: true,
    reason: "auto-mechanical-consistency",
  });
});

test("atomic patch supports a bounded broad-module change set", () => {
  const definition = actionDefinition("patch", {
    features: [PATCH_ACTION_FEATURE],
  });
  const edits = definition.fields.find((field) => field.key === "edits");

  assert.equal(edits.maxItems, 16);
});

test("Codex auto mode exposes guarded batching while preserving explicit settings and local routing", () => {
  const task = 'Extend the existing manifest API and add a CLI.';
  assert.deepEqual(decidePatchAction(task, 'auto', { codex: true }), {
    mode: 'auto', enabled: true, reason: 'auto-codex-edit-batching',
  });
  assert.equal(decidePatchAction(task, 'auto').enabled, false);
  for (const setting of [false, 'off', '0']) {
    assert.equal(decidePatchAction(task, setting, { codex: true }).enabled, false);
  }
  assert.equal(decidePatchAction(task, true, { codex: true }).reason, 'forced-on');
});

test("independent local defects expose patch only in the supported modes", () => {
  for (const task of [
    "Correct a separate issue per module.",
    "Each of the 7 source files has its own configuration error. Repair them.",
    "Every file under parsers has one faulty branch with one bug. Fix them all.",
    "Update imports to fix one typo in each file.",
  ]) {
    assert.equal(decidePatchAction(task, "auto").reason, "auto-independent-multifile", task);
    assert.equal(decidePatchAction(task, "off").enabled, false);
  }
  for (const task of [
    "Read each file and report its own syntax error.",
    "Fix a shared bug. Each file reports one error.",
    "Fix the root cause of a crash across files.",
    "Correct each file's spelling and explain any issues.",
  ]) assert.equal(decidePatchAction(task, "auto").enabled, false, task);
});
