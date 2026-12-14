import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runAgent } from "../src/agent.js";
import { makePlan, rePlan, PLAN_GRAMMAR } from "../src/plan.js";
import { proposeSwarmPlan } from "../src/factory/swarm-cell.js";
import { inspectionPrompt } from "../src/self-review.js";
import { enableReuseGuidance } from "./helpers/reuse-guidance.js";

test("the default workflow passes the plan to the writer without copying planner guidance", async t => {
  enableReuseGuidance(t);
  delete process.env.BANTAM_REUSE_FIRST;
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-plan-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const requests = [];
  const model = { assistantPrefill: "", actTemperature: null, async complete(prompt, options) {
    requests.push(String(prompt));
    const reply = options.grammar === PLAN_GRAMMAR
      ? { goal: "Preserve empty values", steps: ["Inspect the parsing helper", "Run tests"] }
      : { a: "list_dir", p: "." };
    return { content: JSON.stringify(reply), tokens: 10, stoppedEos: true };
  }};
  await runAgent({ workspace, task: "Fix parsing.", planMode: true, model, maxTurns: 1,
    useGrammar: false, grounding: false, progressAwareness: false });
  assert.match(requests[0], /existing helpers/);
  assert.match(requests[1], /Inspect the parsing helper/);
  assert.doesNotMatch(requests[1], /existing helpers/);
});

test("planning and replanning look for reuse without changing the workflow grammar or task", async t => {
  enableReuseGuidance(t);
  const task = "Fix the empty-value branch in normalize().";
  const received = [];
  const plan = { goal: "Normalize values", steps: ["Inspect callers", "Fix normalize", "Run checks"] };
  const model = { async complete(prompt, options) {
    received.push({ prompt, grammar: options.grammar });
    return { content: JSON.stringify(plan) };
  }};
  const options = { model, task, env: "src/values.js", buildRawPrompt: text => text };
  const run = async () => {
    assert.deepEqual(await makePlan(options), plan);
    assert.deepEqual(await rePlan({ ...options, currentPlan: plan, turns: [] }), plan);
  };
  await run();
  process.env.BANTAM_REUSE_FIRST = "0";
  await run();
  assert.equal(received.length, 4);
  for (const [i, { prompt, grammar }] of received.entries()) {
    assert.equal(grammar, PLAN_GRAMMAR);
    assert.ok(prompt.includes(task));
    assert.equal(prompt.includes("existing helpers"), i < 2);
    if (i < 2) assert.match(prompt, /callers.*tests/);
  }
});

test("swarm guidance is confined to planning, including retries, and preserves the exact brief", async t => {
  enableReuseGuidance(t);
  const task = "Export total(values). Do not import other files.";
  const requests = [];
  const worker = { model: "Qwen4-35B-A3B", async generate({ messages, responseSchema }) {
    requests.push({ messages: structuredClone(messages), responseSchema });
    if (requests.length === 1) return { finish: "length", content: "" };
    return { finish: "stop", content: JSON.stringify({
      sharedExample: { input: "[1]", operation: "total([1])", expected: "1" },
      modules: [{ id: "total", brief: "Sum values", handoff: "total(values)", dependsOn: [],
        handoffExample: "assert.equal(api.total([1]), 1);" }],
    }) };
  }};
  const guided = await proposeSwarmPlan({ task, worker });
  process.env.BANTAM_REUSE_FIRST = "off";
  assert.deepEqual(await proposeSwarmPlan({ task, worker }), guided);
  assert.equal(guided.requirements, task);
  assert.equal(requests.length, 3);
  for (const [i, { messages, responseSchema }] of requests.entries()) {
    assert.equal(messages[0].role, "system");
    assert.equal(messages[0].content.includes("built-ins"), i < 2);
    assert.equal(messages[1].content, task);
    assert.deepEqual(responseSchema, requests[0].responseSchema);
  }
  assert.doesNotMatch(JSON.stringify(guided), /built-ins/);
});

test("inspection still requires evidence and rules out style-only changes", t => {
  enableReuseGuidance(t);
  const task = "Preserve input validation.";
  const prompt = () => inspectionPrompt({ task, units: [] });
  assert.match(prompt(), /callers.*public contract/);
  assert.match(prompt(), /successful check/);
  assert.match(prompt(), /style alone unless required/);
  process.env.BANTAM_REUSE_FIRST = "0";
  assert.doesNotMatch(prompt(), /style alone/);
  assert.ok(prompt().includes(task));
});
