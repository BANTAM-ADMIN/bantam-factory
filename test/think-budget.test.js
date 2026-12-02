import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { runAgent } from "../src/agent.js";
import { QWEN_ASSISTANT_PREFILL } from "../src/profiles.js";

import { thinkBudget } from "../src/logic/think-budget.js";

test("no deep budget -> the normal budget, always", () => {
  assert.equal(thinkBudget({ normal: 4096 }), 4096);
  assert.equal(thinkBudget({ normal: 4096, deep: 0, editCount: 0 }), 4096);
});

test("deep budget applies while NO edit has landed — the analysis phase", () => {
  assert.equal(thinkBudget({ normal: 4096, deep: 16384, editCount: 0 }), 16384);
});

test("after the first edit the normal budget returns", () => {
  assert.equal(thinkBudget({ normal: 4096, deep: 16384, editCount: 1 }), 4096);
  assert.equal(thinkBudget({ normal: 4096, deep: 16384, editCount: 40 }), 4096);
});

test("a deep budget smaller than normal never shrinks the think", () => {
  assert.equal(thinkBudget({ normal: 4096, deep: 1024, editCount: 0 }), 4096);
});

test("a one-shot grant hands the deep budget to the next think even after edits", () => {
  assert.equal(thinkBudget({ normal: 4096, deep: 16384, editCount: 9, grant: true }), 16384);
  assert.equal(thinkBudget({ normal: 4096, deep: 16384, editCount: 9, grant: false }), 4096);
  // no deep budget configured -> a grant changes nothing
  assert.equal(thinkBudget({ normal: 4096, deep: 0, editCount: 9, grant: true }), 4096);
});

test("an optional longer pass is spent once after a truncated reasoning call", async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-think-cut-"));
  t.after(() => fs.rmSync(workspace, {recursive: true, force: true}));
  for (const file of ["one", "two", "three"]) fs.writeFileSync(path.join(workspace, file), file);
  const budgets = [];
  const files = ["one", "two", "three"];
  await runAgent({workspace, task: "Read the three files.", maxTurns: 3,
    grounding: false, thinkMode: "always", thinkNPredict: 16, thinkNPredictAfterCutoff: 32,
    verificationPolicy: "after_edit", shellSandbox: "host",
    model: {assistantPrefill: QWEN_ASSISTANT_PREFILL, stop: [], async complete(prompt, opts) {
      if (prompt.endsWith("<think>\n")) {
        budgets.push(opts.nPredict);
        return {content: "Inspect the next file.", tokens: opts.nPredict, stoppedLimit: true};
      }
      return {content: JSON.stringify({a:"read_file",p:files.shift()}), tokens: 8};
    }},
  });
  assert.deepEqual(budgets, [16, 32, 16]);
});
