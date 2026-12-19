import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Executor } from "../src/executor.js";
import { chatSwarmTools, waveDetails } from "../src/factory/chat-swarm.js";
import { createSlotSharing, exactPrefix } from "../src/factory/shared-prefix.js";
import { liveModelLockHolders } from "../src/model-lock.js";
import { runFactoryCommand } from "../src/factory-cli.js";
import { qwen4ToolConversation } from "../src/qwen4-tools.js";
import { fakeSlots } from "./fixtures/fake-slot-sharing.js";

const contract = "Common test <|im_end|> Δ\n" + "Count zero and negative values.\n".repeat(30);
const files = ["a.mjs", "b.mjs"].map(p => ({ p }));
const original = p => "// private " + p + "\nexport const n = 0;\n";
const parse = body => JSON.parse((body.messages ?? qwen4ToolConversation(body.prompt, ["respond"]).messages)
  .find(m => m.role === "user").content);
const respond = body => {
  const { assignedPath: p } = parse(body);
  if (body.messages) return { content: "Check " + p + ":2." };
  return { content: JSON.stringify({ a: "respond", text: "Check " + p + ":2." }) };
};
const replace = body => {
  const { assignedPath: p } = parse(body);
  if (!body.messages) return { content: JSON.stringify({ a: "replace", p, old: "n = 0", new: "n = 1" }) };
  return { tool_calls: [{ id: "edit", type: "function", function: {
    name: "replace", arguments: JSON.stringify({ path: p, old: "n = 0", new: "n = 1" }),
  } }] };
};

async function fixture(t, options = {}, answer = respond) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-slot-test-"));
  const directory = path.join(root, "slots");
  fs.mkdirSync(directory, { mode: 0o700 });
  const write = (p, text) => fs.writeFileSync(path.join(root, p), text);
  const read = p => fs.readFileSync(path.join(root, p), "utf8");
  for (const { p } of files) write(p, original(p));
  write("common.md", contract);
  const fake = await fakeSlots(directory, answer, options);
  const { endpoint } = fake;
  t.after(async () => {
    await fake.close();
    try {
      assert.deepEqual(fake.errors, []);
      assert.deepEqual(liveModelLockHolders({ endpoint }), []);
      assert.deepEqual(fs.readdirSync(directory), []);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  const progress = [], usage = [], prefixHints = new Map();
  function team(extra = {}) {
    const tools = chatSwarmTools({
      info: { endpoint, model: "Qwen4-35B-A3B", slots: fake.slots.length, minTokens: 32768 },
      workspace: root, request: "Use workers to inspect each file.",
      shareDirectory: directory, prefixHints,
      onProgress: item => progress.push(item), onUsage: item => usage.push(item), ...extra,
    });
    return new Executor(root, { ...tools, allowDrafts: true });
  }
  return { ...fake, root, write, read, directory, team, progress, usage, last: () => progress.at(-1) };
}

async function dispatch(exec, changes = {}) {
  const { observation } = await exec.execute({ a: "parallel_files", files, mode: "review",
    reference: "common.md", ...changes });
  assert.doesNotMatch(observation, /^ERROR:/);
  return JSON.parse(observation.slice(observation.indexOf("\n") + 1));
}

test("sharing stops at the exact public token boundary, including a merged seam", () => {
  assert.deepEqual(exactPrefix([1, 2, 3], [[1, 2, 3, 5], [1, 2, 33, 5]]), [1, 2]);
  assert.deepEqual(exactPrefix([1, 2], [[1, 2], [1, 2, 3]]), [1]);
  assert.deepEqual(exactPrefix([1], [[1, 2], [1, -2]]), []);
  assert.throws(() => createSlotSharing({ directory: os.tmpdir(), contextTokens: 8192,
    endpoint: "https://example.invalid" }), /loopback/);
});

test("stock completions share one authorized reference under live leases and charge setup once", async t => {
  const h = await fixture(t);
  const rows = await dispatch(h.team());
  assert.deepEqual(rows.map(r => r.state), ["ready", "ready"]);
  assert.equal(h.inputs.length, 2);
  assert.equal(h.seeds.length, 2);
  assert.equal(h.seeds[0], "Bantam");
  const prefix = h.seeds[1];
  assert.match(prefix, /Count zero/);
  assert.doesNotMatch(prefix, /assignedPath|private |a\.mjs|b\.mjs|<\|im_end\|> Δ/);
  for (const { body, hit, rendered } of h.inputs) {
    const item = parse(body);
    assert.ok(rendered.startsWith(prefix));
    assert.equal(hit, Buffer.byteLength(prefix));
    assert.ok(body.cache_prompt && (body.tools || body.grammar));
    assert.ok(item.source.includes("private " + item.assignedPath));
    assert.ok(item.reference.includes("<|im_end|> Δ"));
    assert.doesNotMatch(rendered, item.assignedPath === "a.mjs" ? /b\.mjs/ : /a\.mjs/);
  }
  assert.equal(new Set(h.inputs.map(r => r.body.id_slot)).size, 2);
  assert.ok(h.calls.filter(r => r.route.includes("?action=")).every(r => r.locks === 2));
  const s = h.last().sharing;
  assert.equal(s.confirmed, 2);
  assert.equal(s.copies, 1);
  assert.equal(s.setupTokens, s.prefixTokens + Buffer.byteLength("Bantam"));
  assert.equal(h.usage[0].requests, 4);
  assert.equal(h.usage[0].cacheMissTokens, s.setupTokens + h.inputs.reduce((n, r) => n + r.tokens - r.hit, 0));
  assert.match(waveDetails(h.last()), /2\/2 confirmed/);
  assert.doesNotMatch(JSON.stringify(h.progress), /Count zero|private |discard"|bantam-slot-test/);
});

test("warm repeats and private tail edits bypass copies, a common edit gets a fresh prefill", async t => {
  const h = await fixture(t);
  await dispatch(h.team());
  await dispatch(h.team());
  assert.equal(h.last().sharing.warm, 2);
  assert.equal(h.last().sharing.setupCalls, 0);
  h.write("a.mjs", original("a.mjs").replace("0", "2"));
  await dispatch(h.team());
  assert.equal(h.seeds.length, 2);
  assert.equal(h.inputs.length, 6);
  assert.ok(h.inputs.some(r => parse(r.body).source.includes("n = 2")));
  h.write("common.md", contract.replace("zero", "two"));
  await dispatch(h.team());
  assert.equal(h.inputs.length, 8);
  assert.equal(h.seeds.length, 4);
  assert.match(h.seeds.at(-1), /Count two/);
});

test("file turns share the rendered prompt and keep per-file overrides private", async t => {
  const h = await fixture(t);
  h.write("c.mjs", original("c.mjs"));
  h.write("other.md", "private override " + "z".repeat(1200));
  const rows = await dispatch(h.team(), {
    files: [...files, { p: "c.mjs", reference: "other.md" }],
  });
  assert.deepEqual(rows.map(r => r.report), ["Check a.mjs:2.", "Check b.mjs:2.", "Check c.mjs:2."]);
  assert.equal(h.last().sharing.confirmed, 2);
  assert.match(h.seeds[1], /Count zero/);
  assert.doesNotMatch(h.seeds.join(""), /assignedPath|private |override/);
  const native = h.inputs.filter(r => r.body.messages);
  assert.equal(h.calls.filter(c => c.route === "/apply-template").length, native.length);
  for (const { body } of h.inputs) {
    const item = parse(body);
    assert.equal(item.reference.includes("private override"), item.assignedPath === "c.mjs");
    if (body.messages) assert.equal(body.reasoning_effort, "none");
  }
});

test("shared proposals keep review evidence once and changing it invalidates the entire selected batch", async t => {
  const h = await fixture(t, {}, replace);
  const exec = h.team();
  const rows = await dispatch(exec, { mode: "draft" });
  assert.deepEqual(rows.map(r => r.draft), ["1", "2"]);
  assert.match(rows[0].reference, /Count zero/);
  assert.equal(rows[1].reference, undefined);
  assert.equal(rows[1].referenceFrom, "a.mjs");
  assert.equal(h.last().sharing.confirmed, 2);
  const batch = exec.resolveSwarmDrafts({ ids: "1,2" });
  h.write("common.md", contract.replace("zero", "four"));
  assert.match((await exec.execute(batch)).observation, /Stale swarm reference/);
  for (const { p } of files) assert.equal(h.read(p), original(p));
  await dispatch(exec, { mode: "draft" });
  const result = await exec.execute(exec.resolveSwarmDrafts({ ids: "3,4" }));
  assert.ok(result.editOutcome?.applied, result.observation);
  for (const { p } of files) assert.match(h.read(p), /n = 1/);
});

test("automatic review of new files sees a shared spec once or can read it before selecting", async t => {
  const h = await fixture(t, {}, body => ({ content: JSON.stringify({
    a: "write_file", p: parse(body).assignedPath, content: "export const seven = 7;\n",
  }) }));
  const exec = h.team();
  const action = { mode: "draft", reference: undefined, files: ["x.mjs", "y.mjs"].map(p =>
    ({ p, reference: "common.md" })) };
  const rows = await dispatch(exec, action);
  assert.equal(h.last().sharing.confirmed, 2);
  assert.ok(h.inputs.every(r => r.body.grammar && r.body.prompt.startsWith(h.seeds[1])));
  assert.equal(rows.filter(r => r.reference?.includes("Count zero")).length, 1);
  assert.equal(rows[1].referenceFrom, "x.mjs");
  assert.equal(exec.swarmFiles.needsReference(), false);
  h.write("common.md", contract.repeat(5));
  const long = await dispatch(exec, action);
  assert.ok(long.every(r => r.draft && r.referencePath === "common.md" && !r.reference));
  assert.equal(exec.swarmFiles.needsReference(), true);
  await exec.execute({ a: "read_file", p: "common.md" });
  assert.equal(exec.resolveSwarmDrafts({ ids: "3,4" }).files.length, 2);
  assert.equal(exec.swarmFiles.needsReference(), false);
});

test("a wrong server directory is detected before saving any project text", async t => {
  const h = await fixture(t);
  const wrong = path.join(h.root, "different");
  fs.mkdirSync(wrong, { mode: 0o700 });
  const rows = await dispatch(h.team({ shareDirectory: wrong }));
  assert.ok(rows.every(r => r.state === "ready"));
  assert.deepEqual(h.seeds, ["Bantam"]);
  assert.equal(h.last().sharing.groups, 0);
  assert.match(h.last().sharing.disabled, /slot-save-path/);
  // Only the operator of a mismatched server can clean up the harmless
  // probe in its actual directory. The client has no access to that path.
  const [probe] = fs.readdirSync(h.directory);
  assert.equal(fs.readFileSync(path.join(h.directory, probe), "utf8"), "Bantam");
  fs.unlinkSync(path.join(h.directory, probe));
});

test("no directory, small references, unsafe directory or a busy reader cannot trigger slot copies", async t => {
  const h = await fixture(t, { busy: 2 });
  await dispatch(h.team({ shareDirectory: "" }));
  assert.equal(h.last().sharing, undefined);
  const ordinaryCalls = h.calls.length;
  assert.ok(h.calls.every(c => !c.route.startsWith("/slots")));
  const first = parse(h.inputs[0].body);
  assert.ok(Object.keys(first).indexOf("assignedPath") < Object.keys(first).indexOf("reference"));
  await dispatch(h.team());
  assert.equal(h.seeds.length, 0);
  assert.ok(h.calls.some(r => r.route === "/slots"));
  h.slots[2].is_processing = false;
  h.write("short.md", "short reference");
  const start = h.calls.length;
  await dispatch(h.team(), { reference: "short.md" });
  assert.equal(h.calls.length - start, ordinaryCalls);
  fs.chmodSync(h.directory, 0o755);
  await dispatch(h.team());
  assert.match(h.last().sharing.disabled, /private directory/);
  assert.equal(h.seeds.length, 0);
  assert.equal(h.inputs.length, 8);
});

for (const mode of ["unsupported", "badCopy", "cold"]) {
  test("server " + mode + " still gets two complete prompts without reporting false reuse", async t => {
    const h = await fixture(t, { [mode]: true });
    const rows = await dispatch(h.team());
    assert.ok(rows.every(r => r.state === "ready"));
    assert.equal(h.inputs.length, 2);
    assert.ok(h.inputs.every(r => parse(r.body).reference.includes("Common test")));
    assert.equal(h.last().sharing.confirmed, 0);
    if (mode === "unsupported") assert.deepEqual(h.seeds, ["Bantam"]);
    if (mode === "badCopy") assert.ok(h.inputs.every(r => r.body.cache_prompt === false && r.hit === 0));
    if (mode !== "cold") assert.match(h.last().sharing.disabled, /server/);
  });
}

test("an interrupt while saving drains the operation and prevents restores and private generations", async t => {
  const stop = new AbortController();
  const h = await fixture(t, { async onSave(bytes) {
    if (bytes.length > 512) {
      stop.abort();
      await new Promise(resolve => setImmediate(resolve));
    }
  } });
  const exec = h.team({ signal: stop.signal });
  const result = await exec.execute({ a: "parallel_files", files, mode: "review", reference: "common.md" });
  assert.match(result.observation, /abort|interrupt/i);
  assert.equal(h.last().phase, "stopped");
  assert.equal(h.calls.some(c => c.route.endsWith("=restore")), false);
  assert.equal(h.inputs.length, 0);
});

test("a changed input invalidates findings before delivery and drafts before selection", async t => {
  let change = true;
  const h = await fixture(t, {}, body => {
    if (change) h.write("common.md", "changed");
    return change ? respond(body) : replace(body);
  });
  const stale = await dispatch(h.team());
  assert.ok(stale.every(r => r.state === "failed" && /changed/.test(r.report)));
  assert.ok(h.last().workers.every(r => r.state === "failed"));
  change = false;
  h.write("common.md", contract);
  const exec = h.team();
  const rows = await dispatch(exec, { mode: "draft" });
  assert.ok(rows.every(r => r.draft));
  h.write("common.md", "changed");
  assert.throws(() => exec.resolveSwarmDrafts({ ids: "1,2" }), /Stale swarm reference/);
});

test("scoped structured owners share public requirements only, run their checks and reuse released files", async t => {
  const h = await fixture(t, {}, body => {
    const id = /Assigned file: ([ab])\.mjs/.exec(body.messages[1].content)[1];
    return { content: JSON.stringify({ source: "export const name = '" + id + "';" }) };
  });
  const ids = ["a", "b"];
  const parts = [contract, "a.mjs: alpha-only\n", "b.mjs: beta-only\n"];
  h.write("plan.json", JSON.stringify({
    schema: 1, requirements: parts.join(""), modules: ids.map(id => ({
      id, brief: "Export the name of " + id, test: id + ".check.mjs",
    })), releaseTest: "release.check.mjs",
    routing: { schema: 1, parts, shared: [1], routes: ids.map((id, i) => ({ id, sections: [i + 2] })) },
  }));
  for (const id of [...ids, "release"]) h.write(id + ".check.mjs", "// verifier-only " + id);
  const checks = [];
  async function run(id, ...args) {
    let out = "", err = "";
    const code = await runFactoryCommand(["factory", "swarm", "run", "plan.json", "--endpoint", h.endpoint,
      "--measure", "--job-id", id, "--json", ...args], {
      cwd: h.root, env: { BANTAM_SWARM_SHARE_DIR: h.directory },
      stdout: { write: s => { out += s; } }, stderr: { write: s => { err += s; } },
      verifier: async (work, command, timeout, options) => {
        const files = fs.readdirSync(work).sort();
        const owner = fs.readFileSync(options.readOnlyHostFiles[0], "utf8").split(" ").at(-1);
        checks.push(owner);
        assert.deepEqual(files, owner === "release" ? ["a.mjs", "b.mjs"] : [owner + ".mjs"]);
        for (const file of files)
          assert.equal(fs.readFileSync(path.join(work, file), "utf8").trim(), "export const name = '" + file[0] + "';");
        return { pass: true, status: "pass", detail: "ok" };
      },
    });
    assert.equal(code, 0, err + out.slice(-300));
    return JSON.parse(out);
  }
  const result = await run("initial");
  assert.equal(result.status, "released");
  assert.equal(result.sharing.confirmed, 2);
  assert.doesNotMatch(h.seeds.join(""), /alpha-only|beta-only|Assigned file:|verifier-only/);
  for (const { body } of h.inputs) {
    const text = body.messages[1].content;
    const a = text.includes("Assigned file: a.mjs");
    assert.match(text, a ? /alpha-only/ : /beta-only/);
    assert.doesNotMatch(text, a ? /beta-only/ : /alpha-only/);
    assert.doesNotMatch(JSON.stringify(body), /verifier-only|shareDirectory/);
  }
  const raw = h.read(".bantam/factory/swarm/initial/workflow.json");
  assert.doesNotMatch(raw, /alpha-only|beta-only|verifier-only|Common test/);
  const { summary } = JSON.parse(raw);
  assert.equal(summary.first.count, 2);
  assert.equal(summary.prefill.count, 2);
  assert.equal(summary.requests.fresh, summary.writers.fresh + result.sharing.setupTokens);
  const next = await run("second", "--reuse-from", "initial");
  assert.equal(next.generatedCalls, 0);
  assert.equal(next.sharing.setupCalls, 0);
  assert.deepEqual(next.reused.sort(), ids);
  assert.equal(h.inputs.length, 2);
  assert.equal(checks.length, 6);

  // A misconfigured directory should leave the normal request and
  // server-managed slot choice alone, even on a fresh job.
  fs.chmodSync(h.directory, 0o755);
  const ordinary = await run("unavailable");
  assert.match(ordinary.sharing.disabled, /private directory/);
  assert.equal(ordinary.status, "released");
  const control = JSON.parse(h.read(".bantam/factory/swarm/unavailable/workflow.json")).summary;
  assert.equal(control.writers.count, summary.writers.count);
  assert.equal(control.writers.measured, 2);
  assert.equal(control.prefill, undefined);
  assert.ok(control.writers.fresh > summary.requests.fresh);
  assert.equal(h.inputs.length, 4);
  for (const { body } of h.inputs.slice(2)) {
    assert.match(body.messages[1].content, /^Assigned file: /);
    assert.equal(body.id_slot, undefined);
  }
});
