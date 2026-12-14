import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { Executor } from "../src/executor.js";
import { chatSwarmTools } from "../src/factory/chat-swarm.js";
import { qwen4ToolConversation, qwen4ToolAction, qwen4Tools } from "../src/qwen4-tools.js";
import { parseAction } from "../src/actions.js";
import { ADVISORY_EXCLUDED_ACTIONS } from "../src/task-intent.js";
import { fullObservation } from "../src/observation-delivery.js";

const info = { endpoint: "http://127.0.0.1:12345", slots: 8 };

function rig(t, { submit, signal, allowDrafts = true, width = 2, options } = {}) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-file-team-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const put = (name, data) => fs.writeFileSync(path.join(workspace, name), data);
  const read = name => fs.readFileSync(path.join(workspace, name), "utf8");
  const entered = [], closed = [], progress = [], usage = [];
  let active = 0, peak = 0;
  const tools = chatSwarmTools({
    request: "Review these files and fix the logic.", workspace, info, signal,
    workerLimit: width, onProgress(value) { progress.push(value); },
    onUsage(value) { usage.push(value); },
    makeModel() {
      return {
        async withTurnLeases(cap, fn, work) {
          assert.equal(cap, info.slots);
          peak = Math.max(peak, ++active);
          try { return await work(); } finally { active--; }
        },
        usageTotals: {},
        async complete(prompt, opts) {
          const verbs = ["replace", "respond", "write_file"].filter(v => opts.grammar.includes(v));
          assert.ok(verbs.length);
          assert.doesNotMatch(opts.grammar, /shell|delegate|parallel_files/);
          assert.ok(opts.streamToStop);
          const { messages } = qwen4ToolConversation(prompt, verbs);
          const input = JSON.parse(messages.find(m => m.role === "user").content);
          entered.push(input);
          assert.ok(!verbs.includes("shell"));
          assert.ok(!verbs.includes("parallel_files"));
          this.usageTotals = { requests: 1, inputTokens: 100, cacheHitTokens: 60, cacheMissTokens: 40, outputTokens: 24 };
          await setImmediate();
          const p = input.assignedPath;
          const value = await submit?.(input, verbs) ?? (verbs.includes("replace")
            ? { a: "replace", p, old: "2 - 1", new: "2 + 1" }
            : verbs.includes("write_file") ? { a: "write_file", p, content: "export const z = 7;\n" }
            : { a: "respond", text: p + ":2 wrong sign." });
          return { content: JSON.stringify(value), stoppedLimit: Boolean(value.cutoff) };
        },
        async close() { closed.push(this); },
      };
    },
  });
  const exec = new Executor(workspace, { ...tools, allowDrafts, ...options });
  const dispatch = async (files = ["a.mjs", "b.mjs"], mode = "draft") => {
    const action = { a: "parallel_files", mode, files: files.map(f => typeof f === "string" ? { p: f } : f) };
    return (await exec.execute(action)).observation;
  };
  const select = ids => exec.resolveSwarmDrafts({ ids });
  return { exec, workspace, read, put, select, dispatch, entered, closed, progress, usage, peak: () => peak };
}

const reports = text => JSON.parse(text.slice(text.indexOf("\n") + 1));

test("parallel file tools are gated, use ordinary path translation and preserve the complete observation", () => {
  const verbs = ["parallel_files", "apply_drafts"];
  const tools = qwen4Tools(verbs);
  const schema = tools[0].function.parameters.properties.files;
  assert.ok(schema.items.properties.path);
  assert.equal(schema.maxItems, 16);
  for (const mode of ["draft", "review"]) {
    const focus = qwen4Tools(["parallel_files", "inspect", "read_file"], false, false, false, mode);
    assert.deepEqual(focus[0].function.parameters.properties.mode.enum, [mode]);
    assert.ok(focus.some(t => t.function.name === "inspect"));
  }
  assert.equal(tools[0].function.parameters.properties.mode.enum, undefined);
  for (const verb of verbs) assert.ok(ADVISORY_EXCLUDED_ACTIONS.includes(verb));
  const files = [{ path: "src/a.js", reference: "test/a.js" }, { path: "b.js" }];
  const payload = { choices: [{ message: { tool_calls: [{ function: {
    name: "parallel_files", arguments: JSON.stringify({ mode: "draft", files, reference: "test" }),
  } }] } }] };
  const raw = qwen4ToolAction(payload, verbs);
  const result = parseAction(raw);
  assert.deepEqual(result.action, {
    a: "parallel_files", mode: "draft", files: [{ p: "src/a.js", reference: "test/a.js" }, { p: "b.js" }], reference: "test",
  });
  assert.equal(fullObservation(result.action), true);
  assert.equal(qwen4ToolAction(payload, ["inspect", "respond"]), "");
});

test("a review has one completion per file and verifiable source lines, without an edit receipt", async t => {
  const h = rig(t);
  for (const p of ["a.mjs", "b.mjs"]) h.put(p, "// sum\nexport const n = 2 - 1;\n");
  const rows = reports(await h.dispatch(undefined, "review"));
  assert.equal(h.peak(), 2);
  assert.equal(h.closed.length, 2);
  assert.equal(h.entered.length, 2);
  assert.equal(h.usage[0].requests, 2);
  for (const row of rows) assert.ok(row.source.includes(row.p + ":2 export const n = 2 - 1;"));
  assert.throws(() => h.select("1"), /current draft/);
});

test("exact changes stay in memory until selected, then pass through the executor as a batch", async t => {
  const h = rig(t);
  h.put("a.mjs", "// sum\nexport const n = 2 - 1;\n");
  h.put("test.mjs", "if (n !== 3) throw Error();");
  const rows = reports(await h.dispatch([{ p: "a.mjs", reference: "test.mjs" }, "b.mjs"]));
  assert.equal(rows[0].old, "2 - 1");
  assert.equal(rows[0].new, "2 + 1");
  assert.equal(rows[1].content, "export const z = 7;\n");
  assert.ok(h.entered.find(v => v.assignedPath === "a.mjs").reference.includes("if (n !== 3)"));
  assert.equal(h.read("a.mjs"), "// sum\nexport const n = 2 - 1;\n");
  assert.throws(() => h.read("b.mjs"), /ENOENT/);
  assert.throws(() => h.select("1,1"), /distinct/);
  assert.throws(() => h.select("1,999"), /distinct/);
  const batch = h.select("1, 2");
  assert.equal(batch.a, "write_batch");
  assert.equal(h.exec.hasPendingEditConfirmation(), false);
  assert.throws(() => h.select("1"), /distinct/);
  const result = await h.exec.execute(batch);
  assert.equal(result.editOutcome?.applied, true, result.observation);
  assert.equal(h.read("a.mjs"), "// sum\nexport const n = 2 + 1;\n");
  assert.equal(h.read("b.mjs"), rows[1].content);
});

test("terse reports get evidence only for an unambiguous symbol in the named source", async t => {
  const h = rig(t, { submit: ({ assignedPath: p }) => ({
    a: "respond", text: p === "b.mjs" ? "other.mjs compute" : p + " compute",
  }) });
  const files = ["a.mjs", "b.mjs", "c.mjs", "d.mjs"];
  for (const p of files) h.put(p, "export async function compute(rows) {\n  return rows.sort();\n}\n");
  h.put("c.mjs", "class compute {}\nfunction compute() {}\n");
  h.put("d.mjs", "// const compute = 1\ncompute();\nexport const computeOther = 2;\n");
  const rows = reports(await h.dispatch(files, "review"));
  assert.ok(rows[0].source.includes("a.mjs:2   return rows.sort();"));
  assert.deepEqual(rows.slice(1).map(r => r.source), [undefined, undefined, undefined]);
});

test("stale selections and edits that change during approval leave every other file untouched", async t => {
  for (const when of ["before", "after"]) {
    const h = rig(t);
    h.put("a.mjs", "export const n = 2 - 1;");
    await h.dispatch();
    if (when === "before") {
      h.put("a.mjs", "export const n = 42;");
      assert.throws(() => h.select("1,2"), /Stale/);
    } else {
      const action = h.select("1,2");
      h.put("b.mjs", "export const z = 0;");
      assert.match((await h.exec.execute(action)).observation, /Stale/);
    }
    assert.equal(h.read("a.mjs"), when === "before" ? "export const n = 42;" : "export const n = 2 - 1;");
  }
});

test("missing permission, bad syntax, ambiguous source and invented targets fail closed", async t => {
  const off = rig(t, { allowDrafts: false });
  assert.match(await off.dispatch(), /batch writes/);
  assert.throws(() => off.select("1"), /disabled/);
  const h = rig(t, { submit: ({ assignedPath: p }) => {
    if (p === "bad.mjs") return { a: "write_file", p, content: "export const = ;;}\n" };
    if (p === "wrong.mjs") return { a: "write_file", p: "unexpected.mjs", content: "a" };
    if (p === "long.mjs") return { a: "write_file", p, content: "x".repeat(6000) };
    if (p === "partial.mjs") return { a: "write_file", p, content: "x", cutoff: true };
    return null;
  } });
  h.put("repeat.mjs", "export const n = 2 - 1 + 2 - 1;");
  const rows = reports(await h.dispatch(["good.mjs", "bad.mjs", "wrong.mjs", "long.mjs", "partial.mjs", "repeat.mjs"]));
  assert.deepEqual(rows.map(r => r.draft ?? null), ["1", "2", null, null, null, null]);
  const result = await h.exec.execute(h.select("1,2"));
  assert.equal(result.editOutcome?.applied, false, result.observation);
  assert.deepEqual(fs.readdirSync(h.workspace), ["repeat.mjs"]);
});

test("references and destinations stay in the workspace and each path is assigned once", async t => {
  const h = rig(t);
  assert.match(await h.dispatch(["a.mjs", "./a.mjs"]), /distinct/);
  assert.match(await h.dispatch(["a.mjs", "../b.mjs"]), /relative/);
  assert.match(await h.dispatch([{ p: "a.mjs", reference: "/b.mjs" }, "b.mjs"]), /relative/);
  fs.symlinkSync(os.tmpdir(), path.join(h.workspace, "elsewhere"));
  const rows = reports(await h.dispatch(["elsewhere/ignored.mjs", "b.mjs"]));
  assert.equal(rows[0].state, "failed");
  assert.equal(h.entered.length, 1);
  await h.dispatch(["x.mjs", "y.mjs"]);
  assert.throws(() => h.select("1"), /current draft/);
});

test("a bounded queue fills a freed slot without waiting for the slowest assignment", async t => {
  let release;
  const slow = new Promise(resolve => { release = resolve; });
  const h = rig(t, { width: 2, async submit({ assignedPath }) {
    if (assignedPath === "a0.mjs") await slow;
    if (assignedPath === "a2.mjs") release();
  } });
  const files = Array.from({ length: 16 }, (_, i) => "a" + i + ".mjs");
  const rows = reports(await h.dispatch(files));
  assert.equal(h.peak(), 2);
  assert.equal(h.closed.length, 16);
  assert.deepEqual(rows.map(r => r.p), files);
  assert.throws(() => h.select("1,2,3,4,5,6,7,8,9"), /1–8/);
  assert.equal(h.select("1,2,3").files.length, 3);
});

test("Ctrl-C cleans up running and queued file workers and invalidates selections", async t => {
  const controller = new AbortController();
  const h = rig(t, { signal: controller.signal, async submit() { controller.abort(); } });
  assert.match(await h.dispatch(["a.mjs", "b.mjs", "c.mjs", "d.mjs"]), /abort|interrupt/i);
  assert.equal(h.closed.length, 2);
  assert.equal(h.progress.at(-1).phase, "stopped");
  assert.throws(() => h.select("1"), /abort/i);
});

test("a request reports separate wall rates, per-slot timings and measured occupancy", async () => {
  const { profileDetails, startChatProfile } = await import("../src/factory/chat-profile.js");
  const record = (index, ms, p, d) => ({
    index, status: "ok", response: { normalized: { timings: {
      prompt_ms: ms, prompt_per_second: p, predicted_ms: ms, predicted_per_second: d,
    } } },
  });
  let tick = 1000, signal;
  const model = {
    requestCursor: () => 1, requestRecords: [record(0, 10000, 5000, 123), record(1, 100, 3000, 100)],
    usageTotals: { inputTokens: 1400, cacheHitTokens: 900, cacheMissTokens: 500, outputTokens: 240, requests: 3 },
  };
  const before = { inputTokens: 400, cacheHitTokens: 300, cacheMissTokens: 100, outputTokens: 40, requests: 1 };
  const p = startChatProfile({ info, model, start: tick, now: () => tick, before,
    sample: async (endpoint, n, s) => { signal = s; return n; } });
  p.round(1300);
  p.worker({ requestRecords: [record(0, 300, 1000, 60)] });
  await setImmediate();
  assert.equal(p.busy(), 8);
  tick += 2000;
  const summary = p.finish();
  assert.ok(signal.aborted);
  assert.equal(summary.peak, 8);
  assert.equal(summary.average, 8);
  assert.equal(summary.fullPercent, 100);
  assert.equal(summary.serverPrefill, 1500);
  assert.equal(summary.serverDecode, 70);
  assert.equal(summary.freshPerSecond, 200);
  assert.equal(summary.outputPerSecond, 100);
  assert.equal(summary.cached, 600);
  assert.equal(summary.requests, 2);
  assert.match(profileDetails(summary), /workers 1\.3s.*lead \+ tools 0\.7s/);
  assert.match(profileDetails(summary), /End to end.*200 fresh t\/s.*100 out t\/s/);
  assert.match(profileDetails(summary), /Per slot.*1500 prefill t\/s.*70 out t\/s/);
});

test("missing occupancy and cache data never create a fictitious prefill rate", async () => {
  const { startChatProfile, profileDetails } = await import("../src/factory/chat-profile.js");
  const model = { usageTotals: { requests: 1, inputTokens: 400, outputTokens: 3 } };
  const p = startChatProfile({ info, model, start: 0, now: () => 1000,
    sample: async () => { throw Error("unavailable"); } });
  await setImmediate();
  const stats = p.finish();
  assert.equal(stats.average, null);
  assert.equal(stats.freshPerSecond, null);
  assert.equal(stats.serverDecode, null);
  assert.doesNotMatch(profileDetails(stats), /NaN|undefined|fresh|prefill|busy peak/);
});

test("declining proposals keeps the workspace empty, and raw IDs cannot bypass the lead's edit checks", async t => {
  const h = rig(t);
  await h.dispatch();
  const notApplied = await h.exec.execute({ a: "apply_drafts", ids: "1,2" });
  assert.match(notApplied.observation, /ERROR/);
  const declined = await h.exec.execute({ a: "apply_drafts", ids: "none" });
  assert.match(declined.observation, /declined/);
  assert.throws(() => h.select("1"), /current draft/);
  assert.deepEqual(fs.readdirSync(h.workspace), []);
});

test("a shared reference supports overrides and is validated before dispatch", async t => {
  const h = rig(t);
  h.put("all.mjs", "// common");
  h.put("one.mjs", "// specific");
  const run = reference => h.exec.execute({ a: "parallel_files", mode: "draft",
    files: [{ p: "a.mjs" }, { p: "b.mjs", reference: "one.mjs" }], reference });
  assert.match((await run("../all.mjs")).observation, /relative/);
  assert.equal(h.entered.length, 0);
  await run("all.mjs");
  assert.match(h.entered.find(v => v.assignedPath === "a.mjs").reference, /common/);
  assert.match(h.entered.find(v => v.assignedPath === "b.mjs").reference, /specific/);
});

test("a directory reference supplies just the matching test, and ambiguous matches stay out of prompts", async t => {
  const h = rig(t);
  fs.mkdirSync(path.join(h.workspace, "test"));
  for (const p of ["a.mjs", "b.mjs"]) h.put(p, "// sum\nexport const n = 2 - 1;\n");
  h.put("test/a.test.mjs", "if (n !== 3) throw Error('a');");
  h.put("test/b.spec.mjs", "if (n !== 3) throw Error('b');");
  h.put("test/b.test.mjs", "two matches");
  h.put("test/other.mjs", "unrelated");
  const rows = reports(await h.dispatch([{ p: "a.mjs", reference: "test/" }, { p: "b.mjs", reference: "test" }]));
  assert.equal(h.entered.length, 1);
  assert.match(h.entered[0].reference, /test\/a.test.mjs/);
  assert.doesNotMatch(h.entered[0].reference, /unrelated|two matches/);
  assert.deepEqual(rows.map(r => r.state), ["ready", "failed"]);
  assert.ok(rows[0].source.includes("a.mjs:2 export const n = 2 - 1;"));
});
