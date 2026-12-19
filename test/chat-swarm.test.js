import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { chatSwarmEndpoint, chatSwarmTools, parseChatSwarm, swarmChatHelp, waveDetails, waveProgress } from "../src/factory/chat-swarm.js";
import { ADVISORY_EXCLUDED_ACTIONS } from "../src/task-intent.js";
import { qwen4Tools, qwen4ToolAction } from "../src/qwen4-tools.js";
import { buildPrompt, systemPrompt } from "../src/prompt.js";
import { SWARM_DELEGATE_FEATURE } from "../src/action-protocol.js";
import { Executor } from "../src/executor.js";

const info = { endpoint: "http://127.0.0.1:8080", slots: 8 };
const tasks = Array.from({ length: 8 }, (_, i) => ({ label: "part " + i, task: "Review part " + i }));
const reports = observation => JSON.parse(observation.split("\n")[1]);

test("a small related edit and its tests stay together unless the operator wants a team", () => {
  const task = "Update reader.ts and types.ts and add tests in reader.spec.ts.";
  const choose = request => chatSwarmTools({ info, request, workerLimit: 4 });
  assert.equal(choose(task).swarmDispatch, undefined);
  assert.equal(choose(task).modelSlotCapacity, info.slots);
  const multi = "Check each unit in one.js, two.js, three.js and four.js.";
  assert.equal(choose(multi).swarmQueueFirst, true);
  assert.equal(choose("Work alone. " + multi).swarmQueueFirst, false);
  assert.equal(choose(task + " Also fix runner.ts.").swarmQueueFirst, false);
  for (const request of ["Use two workers. " + task, "Split this. " + task, "In parallel, " + task,
    task + " Also fix runner.ts.", "Review reader.ts and types.ts for errors.", "Find tests and fix the regression."])
    assert.equal(typeof choose(request).swarmDispatch, "function");
});

test("only work instructions opt out of early dispatch, not file or data contracts", () => {
  const task = "Implement independent changes in a.mjs, b.mjs, c.mjs and d.mjs. ";
  const choose = text => chatSwarmTools({ info, request: task + text });
  assert.equal(chatSwarmTools({ info, request: "x".repeat(12000) + " " + task }).swarmQueueFirst, true);
  for (const contract of ["Trust flags alone. Do not inspect changes.", "Leave test files alone.",
    "Serialize each result.", "Use a serializable format.", "Validate the serial number.",
    "Only read solo.js.", "Each handler preserves sequential IDs."]) {
    assert.equal(choose(contract).swarmQueueFirst, true, contract);
  }
  for (const direction of ["Work alone.", "Alone.", "Handle this alone.", "Work on it alone.", "Work solo.",
    "Run serially.", "Do it by yourself.", "Do not use any workers.", "Don't delegate.", "No subagents.",
    "Don’t use sub-agents.", "Do these one at a time.", "Work on your own.", "Avoid parallelism.",
    "Work in serial.", "Work  alone.", "Solo\nCheck the result."]) {
    assert.equal(choose(direction).swarmQueueFirst, false, direction);
  }
});

test("swarm chat switches modes and preserves prose verbatim alongside explicit Factory commands", () => {
  for (const input of ["", "ON", " on "]) assert.deepEqual(parseChatSwarm(input), { mode: "on" });
  for (const input of ["?", "help", "--help"]) assert.deepEqual(parseChatSwarm(input), { mode: "help" });
  assert.deepEqual(parseChatSwarm(" off "), { mode: "off" });
  assert.deepEqual(parseChatSwarm("1"), { mode: "off" });
  assert.deepEqual(parseChatSwarm("auto"), { mode: "on", limit: null });
  assert.deepEqual(parseChatSwarm("4"), { mode: "on", limit: 4 });
  assert.deepEqual(parseChatSwarm("128"), { mode: "help" });
  for (const request of ["Help me understand it", "Don't replace '--flag' in the files.", "run the tests",
    "compare foo.js and bar.js\nthen explain", "check C:\\bin\\foo"]) {
    assert.deepEqual(parseChatSwarm(request), { mode: "on", request });
  }
  assert.deepEqual(parseChatSwarm("on plan a migration"), { mode: "on", request: "plan a migration" });
  assert.deepEqual(parseChatSwarm("status --json"), { words: ["status", "--json"] });
  assert.deepEqual(parseChatSwarm("help start"), { words: ["start", "--help"] });
  assert.deepEqual(parseChatSwarm("demo"), { words: ["demo"] });
  assert.deepEqual(parseChatSwarm("run plan.json --slots 4"), { words: ["run", "plan.json", "--slots", "4"] });
  assert.deepEqual(parseChatSwarm("start Build a project"), { words: ["start", "Build a project"] });
  assert.deepEqual(parseChatSwarm('start "Two files" --checks-dir "my tests"'),
    { words: ["start", "Two files", "--checks-dir", "my tests"] });
  assert.doesNotMatch(swarmChatHelp(), /--endpoint|--slots/);
});

test("chat delegation stays on the active loopback native model and is opt-in", () => {
  const local = { endpoint: info.endpoint, profile: { nativeTools: true } };
  assert.equal(chatSwarmEndpoint(local), info.endpoint);
  for (const override of [{ apiMode: true }, { codex: true }, { codexBacked: true }, { profile: {} }])
    assert.throws(() => chatSwarmEndpoint({ ...local, ...override }), /local Qwen4/);
  assert.throws(() => chatSwarmEndpoint({ ...local, endpoint: "https://example.invalid" }), /loopback/);
  assert.doesNotMatch(systemPrompt({ nativeTools: true }), /delegate/);
  assert.match(systemPrompt({ nativeTools: true, actionFeatures: [SWARM_DELEGATE_FEATURE] }), /delegate/);
  const { parameters } = qwen4Tools(["delegate"])[0].function;
  assert.equal(parameters.properties.tasks.minItems, 2);
  assert.equal(parameters.properties.tasks.maxItems, 8);
  const message = { tool_calls: [{ function: { name: "delegate", arguments: JSON.stringify({ tasks }) } }] };
  const payload = { choices: [{ message }] };
  assert.deepEqual(JSON.parse(qwen4ToolAction(payload, ["delegate"])), { a: "delegate", tasks });
  assert.equal(qwen4ToolAction(payload, ["inspect", "respond"]), "");
});

function harness({ slots = 8, workerLimit, signal, run } = {}) {
  const progress = [], started = [], closed = [], usage = [], models = [];
  let active = 0, peak = 0;
  const tools = chatSwarmTools({
    info: { ...info, slots }, workerLimit, workspace: "/example", signal, request: "Review the files",
    onProgress: snapshot => progress.push(snapshot),
    onUsage: receipt => usage.push(receipt),
    makeModel(pool, menus) {
      const model = { pool, menus, usageTotals: { requests: 2, inputTokens: 50, cacheHitTokens: 30,
        cacheMissTokens: 20, outputTokens: 10 }, close: async () => { closed.push(model); } };
      models.push(model);
      return model;
    },
    async runWorker(options) {
      const i = started.push(options) - 1;
      peak = Math.max(peak, ++active);
      options.onEvent({ type: "action", action: { a: "read_file" } });
      try {
        if (run) return await run(i, options);
        await setImmediate();
        return { responded: true, summary: "Report " + i };
      } finally { active--; }
    },
  });
  return { ...tools, progress, started, closed, usage, models, peak: () => peak };
}

test("the executor has no fallback delegation path outside swarm chat", async () => {
  const exec = new Executor(process.cwd());
  const denied = await exec.execute({ a: "delegate", tasks });
  assert.match(denied.observation, /delegation is disabled/);
});

test("eight workers overlap and share only the native schema cache, never mutating capabilities", async () => {
  const h = harness();
  const result = await h.swarmDispatch(tasks);
  assert.equal(h.modelSlotCapacity, 8);
  assert.equal(h.peak(), 8);
  assert.equal(h.models.length, 8);
  assert.equal(new Set(h.models).size, 8);
  assert.equal(new Set(h.models.map(m => m.menus)).size, 1);
  assert.deepEqual(new Set(h.closed), new Set(h.models));
  for (const [i, opts] of h.started.entries()) {
    assert.equal(opts.workspace, "/example");
    assert.equal(opts.model.pool.endpoint, info.endpoint);
    assert.equal(opts.pinModelSlot, true);
    assert.equal(opts.modelSlotCapacity, 8);
    assert.equal(opts.advisoryMode, true);
    assert.equal(opts.shellNetwork, false);
    assert.equal(opts.verificationScript, null);
    assert.equal(opts.commonplace, false);
    assert.equal(opts.swarmDispatch, undefined);
    assert.equal(opts.excludeActions, ADVISORY_EXCLUDED_ACTIONS);
    for (const action of ["delegate", "shell", "replace", "write_file", "write_batch", "delete_file", "probe", "done"])
      assert.ok(opts.excludeActions.includes(action), action);
    assert.ok(opts.task.endsWith(tasks[i].task));
  }
  assert.deepEqual(h.progress[0].workers.map(w => w.state), tasks.map(() => "queued"));
  assert.equal(h.progress.at(-1).phase, "review");
  assert.equal(waveProgress(h.progress.at(-1)), "8/8 reports");
  assert.equal(h.usage.length, 1);
  assert.equal(h.usage[0].requests, 16);
  assert.equal(h.usage[0].outputTokens, 80);
  assert.match(result, /untrusted proposals/);
  assert.deepEqual(reports(result).map(w => w.report), tasks.map((_, i) => "Report " + i));
});

test("smaller teams cover every assignment once and never reserve an extra slot for the lead", async () => {
  for (const workerLimit of [2, 3, 4, 8]) {
    const h = harness({ workerLimit });
    await h.swarmDispatch(tasks);
    assert.equal(h.peak(), workerLimit);
    assert.equal(h.started.length, workerLimit);
    assert.ok(h.started.every(w => w.modelSlotCapacity === 8));
    for (const t of tasks) assert.equal(h.started.filter(w => w.task.includes(t.task)).length, 1);
  }
  assert.throws(() => harness({ workerLimit: 9 }), /workers/);
});

test("admission queues excess work and partial failures leave bounded, ordered evidence", async () => {
  const h = harness({ slots: 2, async run(i) {
    if (i === 0) await setImmediate();
    if (i === 2) throw Error("internal detail");
    if (i === 3) return { responded: false, summary: "incomplete" };
    return { responded: true, summary: String(i) + ".".repeat(8000) };
  } });
  const result = await h.swarmDispatch(tasks);
  assert.equal(h.peak(), 2);
  assert.equal(h.closed.length, 8);
  assert.equal(h.usage[0].requests, 16);
  assert.doesNotMatch(result, /internal detail|incomplete/);
  assert.deepEqual(reports(result).map(w => w.report?.[0]), ["0", "1", undefined, undefined, "4", "5", "6", "7"]);
  assert.ok(result.length < 11000);
  assert.equal(waveProgress(h.progress.at(-1)), "6/8 reports · 2 failed");
});

test("cancelling a round stops queued workers and waits for active ones to close", async () => {
  const controller = new AbortController();
  const h = harness({ slots: 2, signal: controller.signal, async run(i, options) {
    await setImmediate();
    if (i === 0) controller.abort(Error("user stopped"));
    options.signal.throwIfAborted();
  } });
  await assert.rejects(h.swarmDispatch(tasks), /user stopped/);
  assert.equal(h.started.length, 2);
  assert.equal(h.closed.length, 2);
  assert.equal(h.progress.at(-1).phase, "stopped");
  assert.ok(h.progress.at(-1).workers.every(w => w.state === "stopped"));
  await assert.rejects(h.swarmDispatch(tasks), /user stopped/);
  assert.equal(h.started.length, 2);
});

test("reject bad assignments before starting a model, keep progress compact and terminal-safe", async () => {
  const h = harness();
  for (const bad of [null, [tasks[0]], [tasks[0], {}], [...tasks, tasks[1]], [tasks[0], tasks[0]]])
    assert.match(await h.swarmDispatch(bad), /requires|Duplicate/);
  assert.equal(h.models.length, 0);
  await h.swarmDispatch([{ label: "\x1b[2J\n\x07\u202ework", task: "Inspect one file" }, ...tasks.slice(1)]);
  const view = { ...h.progress.at(-1), elapsedMs: 2000 };
  assert.doesNotMatch(waveDetails(view), /[\x1b\x07\u202e]|Inspect one file|Report 0/);
  assert.match(waveDetails(view), /80 fresh t\/s · 40 out t\/s/);
  assert.doesNotMatch(waveDetails({ ...view, usage: { requests: 1, outputTokens: 3 } }), /fresh/);
  assert.ok(waveDetails(view, 42).split("\n").every(line => line.length < 42));
});

test("the lead gets every report, including the middle of a long batch, with only observed source excerpts", async () => {
  const h = harness({ async run(i) {
    const p = "part-" + i + ".js";
    return {
      responded: true, summary: p + ":3 should use a copy. Unseen.js:4\n" + "detail ".repeat(125),
      turns: [
        { i: 0, action: { a: "read_file", p }, observation: p +
          " (6 lines, showing 1-6):\n1\t// Input is immutable.\n2\tfunction apply(xs) {\n3\t  return xs.sort();\n4\t}\n5\t\n6\t// unrelated\n— end of file" },
        { i: 1, action: { a: "respond" }, observation: "Unseen.js (4 lines, showing 4-4):\n4\tmade up\n" },
      ],
    };
  } });
  const observation = await h.swarmDispatch(tasks);
  assert.ok(observation.length > 4000);
  for (const [i, row] of reports(observation).entries()) {
    assert.ok(row.source.includes("part-" + i + ".js:3   return xs.sort();"));
    assert.doesNotMatch(JSON.stringify(row.source), /made up|unrelated/);
  }
  const actual = [];
  buildPrompt({ task: "Review these files", env: "", nativeTools: true, actionFeatures: [SWARM_DELEGATE_FEATURE],
    turns: [{ i: 0, action: { a: "delegate", tasks }, observation }],
    onRenderedObservation: (_, text) => actual.push(text) });
  assert.equal(actual[0], observation);
});
