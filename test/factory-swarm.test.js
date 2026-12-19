import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { localSwarmWorker, proposeSwarmPlan, readSwarmPlan, runFactorySwarm } from "../src/factory/swarm-cell.js";
import { FactoryStore } from "../src/factory/store.js";
import { runFactoryCommand } from "../src/factory-cli.js";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "factory-swarm-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "plan.json");
  const modules = [
    { id: "alpha", brief: "alpha API", test: "alpha.check" },
    { id: "beta", brief: "beta API", test: "beta.check" },
    { id: "join", brief: "join API", dependsOn: ["alpha", "beta"], test: "join.check" },
  ];
  for (const id of ["alpha", "beta", "join", "final"]) {
    fs.writeFileSync(path.join(root, id + ".check"), id === "final" ? "hidden final sentinel" : id);
  }
  const savePlan = () =>
    fs.writeFileSync(file, JSON.stringify({ schema: 1, modules, releaseTest: "final.check" }));
  savePlan();
  return { root, file, modules, savePlan };
}
const reply = (source) => ({ finish: "stop", content: JSON.stringify({ source }) });
const passed = { pass: true, status: "pass", detail: "pass" };
const failed = { pass: false, status: "fail", detail: "not ok 1\nexpected proper result" };
const owner = (call) => /^Assigned file: ([a-z-]+)\.mjs/.exec(call.messages[1].content)[1];
const checkName = (options) => fs.readFileSync(options.readOnlyHostFiles[0], "utf8");
const client = (generate) => ({ model: "local-test", slots: 2, generate });

function runFixtureCheck(dir, options) {
  const env = {...process.env};
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ["--test", options.readOnlyHostFiles[0]], {cwd: dir, env, encoding: "utf8"});
  return {pass: result.status === 0, status: result.status === 0 ? "pass" : "fail", detail: result.stdout};
}

test("swarm checks can import the same candidate module relative to the check or the working directory", async (t) => {
  const fx = fixture(t);
  for (const id of ["alpha", "beta"]) {
    fs.writeFileSync(path.join(fx.root, id + ".check"), [
      "import assert from 'node:assert/strict';",
      "import fs from 'node:fs';",
      "import { resolve } from 'node:path';",
      "import { pathToFileURL } from 'node:url';",
      `import * as relative from './${id}.mjs';`,
      `const fromCwd = await import(pathToFileURL(resolve('${id}.mjs')));`,
      "assert.strictEqual(relative, fromCwd);",
      `assert.deepEqual(fs.readdirSync('.'), ['${id}.mjs']);`,
      "assert.equal(fs.existsSync(new URL('./join.mjs', import.meta.url)), false);",
    ].join("\n"));
  }
  const check = [
    "import assert from 'node:assert/strict';",
    "import { token } from './alpha.mjs';",
    "import { joined } from './join.mjs';",
    "assert.strictEqual(token, joined);",
  ].join("\n");
  for (const id of ["join", "final"]) fs.writeFileSync(path.join(fx.root, id + ".check"), check);
  const worker = client(async call => reply(owner(call) === "join"
    ? "export { token as joined } from './alpha.mjs';" : "export const token = {};"));
  const verifier = process.env.BANTAM_LIVE_SANDBOX_TEST === "1"
    ? undefined : (dir, _cmd, _ms, options) => runFixtureCheck(dir, options);
  const result = await runFactorySwarm({ ...fx, worker, verifier, jobId: "relative-imports" });
  assert.equal(result.status, "released", JSON.stringify(result.held));
  assert.equal(result.generatedCalls, 3);
  assert.deepEqual(fs.readdirSync(result.candidate).sort(), ["alpha.mjs", "beta.mjs", "join.mjs"]);
});

test("schedules siblings together and releases only after verified dependencies and the integration check", async (t) => {
  const fx = fixture(t);
  const done = new Set();
  let active = 0,
    peak = 0;
  const worker = client(async (call) => {
    const id = owner(call);
    const prompt = call.messages[1].content;
    assert.doesNotMatch(prompt, /hidden final sentinel/);
    if (id === "join") {
      assert.deepEqual([...done].sort(), ["alpha", "beta"]);
      assert.match(prompt, /Approved sibling .\/alpha.mjs\nalpha API/);
      assert.doesNotMatch(prompt, /SOURCE alpha/);
    } else {
      assert.doesNotMatch(prompt, /Approved sibling/);
    }
    peak = Math.max(peak, ++active);
    await delay(12);
    active--;
    return reply("SOURCE " + id);
  });
  const verifier = async (dir, command, timeout, options) => {
    const id = checkName(options);
    if (id === "alpha" || id === "beta") assert.deepEqual(fs.readdirSync(dir), [id + ".mjs"]);
    else assert.deepEqual(fs.readdirSync(dir).sort(), ["alpha.mjs", "beta.mjs", "join.mjs"]);
    done.add(id);
    return passed;
  };
  const first = await runFactorySwarm({ ...fx, worker, verifier, slots: 16, jobId: "first" });
  assert.equal(first.status, "released");
  assert.equal(peak, 2);
  assert.equal(first.slots, 2);
  assert.equal(first.generatedCalls, 3);
  assert.equal(fs.readFileSync(path.join(first.candidate, "alpha.mjs"), "utf8"), "SOURCE alpha");
  assert.equal(new FactoryStore(fx.root).load("first").at(-1).type, "job.released");
  await assert.rejects(runFactorySwarm({ ...fx, worker, verifier, jobId: "first" }), /already exists/);
  done.clear();
  const reused = await runFactorySwarm({ ...fx, worker, verifier, jobId: "recheck", reuseFrom: "first" });
  assert.equal(reused.status, "released");
  assert.deepEqual([...done].sort(), ["alpha", "beta", "hidden final sentinel", "join"]);
  assert.equal(reused.generatedCalls, 0);
  assert.equal(reused.reused.length, 3);
});

test("cutoff starts a larger fresh attempt while failed public assertions carry the complete candidate", async (t) => {
  const fx = fixture(t);
  const prompts = { alpha: [], beta: [], join: [] };
  const worker = client(async (call) => {
    const id = owner(call);
    prompts[id].push(call);
    if (id === "alpha" && prompts.alpha.length === 1)
      return { finish: "length", content: "PARTIAL NEVER EXECUTE" };
    if (id === "beta" && prompts.beta.length === 1) return reply("BROKEN SOURCE");
    return reply("GOOD " + id);
  });
  const verifier = async (dir, command, timeout, options) => {
    for (const f of fs.readdirSync(dir))
      assert.doesNotMatch(fs.readFileSync(path.join(dir, f), "utf8"), /PARTIAL/);
    if (
      checkName(options) === "beta" &&
      fs.readFileSync(path.join(dir, "beta.mjs"), "utf8") === "BROKEN SOURCE"
    )
      return failed;
    return passed;
  };
  const res = await runFactorySwarm({ ...fx, worker, verifier, maxTokens: 990, jobId: "repair" });
  assert.equal(res.status, "released");
  assert.equal(res.generatedCalls, 5);
  assert.equal(prompts.alpha[1].maxTokens, 2200);
  assert.doesNotMatch(prompts.alpha[1].messages[1].content, /PARTIAL NEVER EXECUTE/);
  assert.match(prompts.beta[1].messages[1].content, /expected proper result/);
  assert.match(prompts.beta[1].messages[1].content, /BROKEN SOURCE/);
  assert.equal(prompts.beta[1].maxTokens, 990);
});

test("an unusable revision keeps the accepted source and owner feedback on retry", async t => {
  const fx = fixture(t);
  const verifier = async () => passed;
  const accepted = "export const label = 'original';";
  const base = await runFactorySwarm({...fx, verifier, worker: client(async c => reply(owner(c) === "alpha" ? accepted : owner(c))), jobId: "first"});
  assert.equal(base.status, "released");
  const reviewFile = path.join(fx.root, "note.txt");
  fs.writeFileSync(reviewFile, "Update only the label.");
  for (const [jobId, finish, reviewEdits, notice, budget] of [
    ["cutoff", "length", false, /output limit/, 2200],
    ["malformed", "stop", false, /complete source handoff/, 990],
    ["cutoff-edits", "length", true, /output limit/, 2200],
  ]) {
    const calls = [];
    const worker = client(async call => {
      calls.push(call);
      return calls.length === 1 ? {finish, content: "DISCARDED DRAFT"} : reply("export const label = 'updated';");
    });
    worker.supportsRepairEdits = true;
    const job = await runFactorySwarm({...fx, verifier, worker, jobId, reuseFrom: "first",
      reviewOwner: "alpha", reviewFile, reviewEdits, maxTokens: 990});
    assert.equal(job.status, "released");
    assert.deepEqual(calls.map(owner), ["alpha", "alpha"]);
    assert.equal(Boolean(calls[0].responseSchema), reviewEdits);
    assert.equal(calls[1].responseSchema, undefined);
    const prompt = calls[1].messages[1].content;
    assert.ok(prompt.includes("Previous implementation of your file:\n" + accepted));
    assert.match(prompt, /Update only the label/);
    assert.match(prompt, notice);
    assert.doesNotMatch(prompt, /DISCARDED DRAFT|hidden final sentinel/);
    assert.equal(calls[1].maxTokens, budget);
  }
});

test("a cutoff repairing a replayed public failure keeps the tested candidate and fresh diagnostic", async t => {
  const fx = fixture(t);
  const broken = "export const value = 'wrong';";
  const verifier = async (dir, _command, _timeout, options) =>
    checkName(options) === "alpha" && fs.readFileSync(path.join(dir, "alpha.mjs"), "utf8") === broken ? failed : passed;
  const initial = await runFactorySwarm({...fx, verifier, jobId: "held",
    worker: client(async c => reply(owner(c) === "alpha" ? broken : owner(c)))});
  assert.equal(initial.status, "held");
  const calls = [];
  const worker = client(async call => {
    if (owner(call) !== "alpha") return reply(owner(call));
    calls.push(call);
    return calls.length === 1 ? {finish: "length", content: "UNFINISHED REPAIR"} : reply("export const value = 'fixed';");
  });
  const repaired = await runFactorySwarm({...fx, verifier, worker, jobId: "retry", reuseFrom: "held"});
  assert.equal(repaired.status, "released");
  const prompt = calls[1].messages[1].content;
  assert.ok(prompt.includes("Previous complete candidate:\n" + broken));
  assert.match(prompt, /expected proper result/);
  assert.match(prompt, /output limit/);
  assert.doesNotMatch(prompt, /UNFINISHED REPAIR|hidden final sentinel/);
});

test("a public repair prompt names independent failures even when only the last prints an assertion stack", async (t) => {
  const fx = fixture(t);
  const calls = [];
  const worker = client(async (call) => {
    calls.push(call);
    return reply(owner(call));
  });
  const detail = [
    "ok 4 - keep independent queues separate",
    "ok 5 - deferred case # SKIP",
    "not ok 1 - settle the waiting caller",
    "  error: 'original promise timed out'",
    "not ok 2 - keep old callers after invalidation",
    "  error: 'old generation timed out'",
    "not ok 3 - preserve batch order",
    "  error: 'unexpected key order'",
    "  name: 'AssertionError'",
    "  stack: |-",
    "    file:///tmp/job/check/work/alpha.mjs:1:9",
  ].join("\n");
  let rejected = false;
  const verifier = async (_dir, _cmd, _ms, opts) => {
    if (checkName(opts) === "alpha" && !rejected) {
      rejected = true;
      return { ...failed, detail };
    }
    return passed;
  };
  const job = await runFactorySwarm({ ...fx, worker, verifier, jobId: "multi-failure" });
  assert.equal(job.status, "released");
  const repair = calls.filter((call) => owner(call) === "alpha")[1].messages[1].content;
  for (const fact of ["original promise timed out", "old generation timed out", "preserve batch order"]) {
    assert.ok(repair.includes(fact), fact);
  }
  assert.match(repair, /alpha\.mjs:1:9  alpha/);
  assert.match(repair, /Already passing on this candidate; preserve: keep independent queues separate/);
  assert.doesNotMatch(repair, /deferred case/);
  assert.doesNotMatch(repair, /hidden final sentinel/);
});

test("repair prompts point to the executed assertion among inverse neighbors for public checks and handoffs", async t => {
  const fx = fixture(t);
  const setup = [
    "import assert from 'node:assert/strict';",
    "import { pathToFileURL } from 'node:url';",
    "import { resolve } from 'node:path';",
    "const api = await import(pathToFileURL(resolve('alpha.mjs')));",
  ];
  const cold = "assert.equal(api.flip('cold'), 'warm');";
  const warm = "assert.equal(api.flip('warm'), 'cold');";
  const publicCheck = [...setup, cold, warm].join("\n");
  fs.writeFileSync(path.join(fx.root, "alpha.check"), publicCheck);
  fx.modules[1].handoffExample = [warm, cold].join("\n");
  fx.savePlan();
  const calls = {};
  const worker = client(async call => {
    const log = calls[owner(call)] ??= [];
    log.push(call);
    return reply(log.length === 1 ? "export const flip = x => x;" : "export const flip = x => x === 'warm' ? 'cold' : 'warm';");
  });
  const verifier = async (dir, _cmd, _ms, options) => {
    const body = checkName(options);
    return body === publicCheck || body.includes("public handoff for beta") ? runFixtureCheck(dir, options) : passed;
  };
  const job = await runFactorySwarm({...fx, worker, verifier, jobId: "inverse-neighbors"});
  assert.equal(job.status, "released");
  for (const [id, row, source, other, actual, expected] of [
    ["alpha", 5, cold, warm, "cold", "warm"],
    ["beta", 7, warm, cold, "warm", "cold"],
  ]) {
    const prompt = calls[id][1].messages[1].content;
    const start = prompt.indexOf("Failing public assertion at ");
    const full = prompt.indexOf("Public test source for this failure:");
    assert.ok(start >= 0 && start < full, prompt);
    assert.equal(prompt.slice(start, full).trimEnd(), [
      "Failing public assertion at check.test.mjs:" + row + ":8",
      source, "       ^", "Actual: '" + actual + "'", "Expected: '" + expected + "'",
    ].join("\n"));
    assert.ok(prompt.slice(full).includes(other));
    assert.doesNotMatch(prompt, /hidden final sentinel/);
  }
});

test("a module assertion and a check shared with release cannot contribute a public assertion snippet", async t => {
  const fx = fixture(t);
  const checker = "import {pathToFileURL} from 'node:url'; import {resolve} from 'node:path';\n"
    + "const api = await import(pathToFileURL(resolve('alpha.mjs')));\napi.read();";
  fs.writeFileSync(path.join(fx.root, "alpha.check"), checker);
  const heldOut = "import assert from 'node:assert/strict';\nassert.equal(1, 2); // private fixture marker";
  for (const name of ["beta.check", "final.check"]) fs.writeFileSync(path.join(fx.root, name), heldOut);
  const calls = {}, seen = new Set();
  const worker = client(async call => {
    (calls[owner(call)] ??= []).push(call);
    return reply("import assert from 'node:assert/strict'; export function read() { assert.equal(1, 2); }");
  });
  const verifier = async (dir, _cmd, _ms, opts) => {
    const text = checkName(opts);
    if (![checker, heldOut].includes(text) || seen.has(text)) return passed;
    seen.add(text);
    return runFixtureCheck(dir, opts);
  };
  const job = await runFactorySwarm({...fx, worker, verifier, jobId: "private-or-external-assertion"});
  assert.equal(job.status, "released");
  for (const id of ["alpha", "beta"]) {
    const prompt = calls[id][1].messages[1].content;
    assert.doesNotMatch(prompt, /Failing public assertion at|private fixture marker/);
  }
});

test("a held run keeps passing owners and reuses them in a new traveler", async (t) => {
  const fx = fixture(t);
  const verifier = async () => passed;
  const bad = client(async (call) =>
    owner(call) === "beta" ? { finish: "stop", content: "here is your code" } : reply(owner(call)),
  );
  const first = await runFactorySwarm({ ...fx, worker: bad, verifier, jobId: "held" });
  assert.equal(first.status, "held");
  assert.equal(first.held.beta, "invalid-handoff");
  assert.deepEqual(first.waiting, ["join"]);
  assert.equal(first.candidate, null);
  const worker = client(async (call) => reply(owner(call)));
  const recovered = await runFactorySwarm({ ...fx, worker, verifier, jobId: "fixed", reuseFrom: "held" });
  assert.equal(recovered.status, "released");
  assert.deepEqual(recovered.reused, ["alpha"]);
  assert.equal(recovered.generatedCalls, 2);
  fx.modules[0].brief += " changed";
  fx.savePlan();
  const changed = client(async (call) => reply(owner(call) + " v2"));
  const delta = await runFactorySwarm({
    ...fx,
    worker: changed,
    verifier,
    jobId: "changed",
    reuseFrom: "fixed",
  });
  assert.equal(delta.status, "released");
  assert.deepEqual(delta.reused, ["beta"]);
  assert.equal(delta.generatedCalls, 2);
});

test("packaged swarms and the independent judge use the same acceptance files", () => {
  for (const id of ["box-office", "copydesk", "shift"]) {
    const dir = path.resolve("examples/factory/swarm-" + id);
    const file = path.join(dir, "plan.json");
    const { modules, acceptance, finalCheck } = readSwarmPlan(file);
    const instrument = JSON.parse(fs.readFileSync(path.join(dir, "instrument.json")));
    assert.deepEqual(instrument.checks, [{ kind: "holdout", test: "acceptance.mjs" }]);
    assert.equal(acceptance, fs.readFileSync(path.join(dir, "acceptance.mjs"), "utf8"));
    assert.notEqual(acceptance, finalCheck);
    assert.ok(!JSON.stringify(modules).includes("acceptance.mjs"));
  }
});

test("the shift acceptance check catches a single bad start minute after release passes", async t => {
  const { root } = fixture(t);
  const file = path.resolve("examples/factory/swarm-shift/plan.json");
  const verifier = (dir, _cmd, _ms, options) => runFixtureCheck(dir, options);
  for (const broken of [true, false]) {
    const sources = {
      clock: String.raw`export function clockMinutes(text) {
        if (typeof text !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(text)) return null;
        return Number(text.slice(0, 2)) * 60 + Number(text.slice(3));
      }`,
      label: String.raw`export function normalizeLabel(text) {
        if (typeof text !== "string") return null;
        const label = text.trim().replace(/\s+/g, " ").toUpperCase();
        return label && [...label].length <= 18 ? label : null;
      }`,
      shift: `import { clockMinutes } from "./clock.mjs";
        import { normalizeLabel } from "./label.mjs";
        export function summarizeShift(row) {
          if (!row || Array.isArray(row)) return null;
          const label = normalizeLabel(row.label);
          const start = clockMinutes(row.start), end = clockMinutes(row.end);
          if (!label || start === null || end === null) return null;
          const minutes = (end - start + 1440) % 1440;
          return { label, minutes: ${broken ? "start === 1 ? minutes + 1 : minutes" : "minutes"} };
        }`,
    };
    const worker = client(async request => {
      assert.doesNotMatch(JSON.stringify(request.messages), /every starting minute|normalized label in code points/);
      return reply(sources[owner(request)]);
    });
    const result = await runFactorySwarm({ root, file, worker, verifier, jobId: broken ? "shift-fail" : "shift-pass" });
    assert.equal(result.finalVerification?.pass, true, result.reason);
    assert.equal(result.acceptance?.pass, !broken, result.reason);
    assert.equal(result.status, broken ? "held" : "released");
    assert.equal(Boolean(result.candidate), !broken);
  }
});

test("a failed independent integration check holds the job and does not publish a candidate", async (t) => {
  const fx = fixture(t);
  const worker = client(async (call) => reply(owner(call)));
  const verifier = async (dir, cmd, ms, options) =>
    checkName(options) === "hidden final sentinel"
      ? { ...failed, detail: "not ok 1 - downstream offset mismatch\nnot ok 2 - undo after emoji" }
      : passed;
  const result = await runFactorySwarm({ ...fx, worker, verifier, jobId: "wrong" });
  assert.equal(result.status, "held");
  assert.equal(result.finalVerification.status, "fail");
  assert.deepEqual(result.failedReleaseChecks, ["downstream offset mismatch", "undo after emoji"]);
  assert.match(result.reason, /downstream offset mismatch/);
  assert.equal(fs.existsSync(path.join(fx.root, "swarm/wrong/candidate")), false);
  assert.equal(new FactoryStore(fx.root).load("wrong").at(-1).type, "job.blocked");
});

test("rejects invalid dependency graphs before any inference or job creation", async (t) => {
  const fx = fixture(t);
  fx.modules[0].dependsOn = ["join"];
  fx.savePlan();
  await assert.rejects(
    runFactorySwarm({ ...fx, worker: client(() => assert.fail()), jobId: "cycle" }),
    /dependency cycle/,
  );
  assert.deepEqual(new FactoryStore(fx.root).list(), []);
});

test("keeps a compatible integrator across a changed implementation and repairs an incompatible one", async (t) => {
  const fx = fixture(t);
  fx.modules[0].handoff = "constant public API";
  fx.savePlan();
  const first = await runFactorySwarm({
    ...fx,
    worker: client(async (call) => reply(owner(call))),
    verifier: async () => passed,
    jobId: "base",
  });
  assert.equal(first.status, "released");
  fx.modules[0].brief += " new behavior";
  fx.savePlan();
  const worker = client(async (call) => reply(owner(call) + "-new"));
  const change = await runFactorySwarm({
    ...fx,
    worker,
    verifier: async () => passed,
    jobId: "compatible",
    reuseFrom: "base",
  });
  assert.equal(change.generatedCalls, 1);
  assert.equal(change.owners.join.reuseMode, "changed-dependency-source");
  const verifier = async (dir, command, timeout, options) => {
    if (checkName(options) === "join" && fs.readFileSync(path.join(dir, "join.mjs"), "utf8") === "join")
      return failed;
    return passed;
  };
  const repaired = await runFactorySwarm({
    ...fx,
    worker,
    verifier,
    jobId: "incompatible",
    reuseFrom: "base",
  });
  assert.equal(repaired.status, "released");
  assert.equal(repaired.generatedCalls, 2);
  assert.equal(repaired.owners.join.reusedFrom, null);
  const repair = JSON.parse(fs.readFileSync(path.join(fx.root, "swarm/incompatible/attempts/join-1.json")));
  assert.match(repair.messages[1].content, /expected proper result/);
  assert.match(repair.messages[1].content, /Previous complete candidate:\njoin/);
});

test("an unreadable cached receipt can be regenerated and an invalid immutable artifact cannot be released", async (t) => {
  const fx = fixture(t);
  const worker = client(async (call) => reply(owner(call)));
  const options = { ...fx, worker, verifier: async () => passed };
  const base = await runFactorySwarm({ ...options, jobId: "base" });
  fs.writeFileSync(path.join(fx.root, "swarm/base/owners/beta.json"), "{");
  const repair = await runFactorySwarm({ ...options, jobId: "repair-cache", reuseFrom: "base" });
  assert.equal(repair.status, "released");
  assert.equal(repair.generatedCalls, 1);
  assert.ok(repair.cacheErrors.beta);
  const store = new FactoryStore(fx.root);
  fs.writeFileSync(store.blobs.pathFor(base.owners.alpha.artifactRef), "invalid bytes");
  const damaged = await runFactorySwarm({ ...options, jobId: "damaged", reuseFrom: "repair-cache" });
  assert.equal(damaged.status, "held");
  assert.match(damaged.held.alpha, /blob hash mismatch/);
  assert.equal(damaged.candidate, null);
});

test("holds a failed inference request and preserves the prompt for diagnosis", async (t) => {
  const fx = fixture(t);
  const worker = client(async (call) => {
    if (owner(call) === "beta") throw Error("request interrupted");
    return reply(owner(call));
  });
  const run = await runFactorySwarm({ ...fx, worker, verifier: async () => passed, jobId: "lost" });
  assert.equal(run.status, "held");
  assert.equal(run.held.beta, "request interrupted");
  const record = JSON.parse(fs.readFileSync(path.join(fx.root, "swarm/lost/attempts/beta-1.json")));
  assert.match(record.messages[1].content, /beta API/);
  assert.equal(record.error, "request interrupted");
});

test("uses Qwen4 effort only for its matching template and retains structured output on the 27B", async (t) => {
  let model = "Qwen4-35B-A3B";
  const calls = [];
  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/slots") return res.end(JSON.stringify([{ id: 0, n_ctx: 16384 }, { id: 1, n_ctx: 8192 }]));
    if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: model }] }));
    let body = "";
    for await (const part of req) body += part;
    calls.push(JSON.parse(body));
    res.end(
      JSON.stringify({
        choices: [
          { finish_reason: "stop", message: { content: JSON.stringify({ source: "export default 1;" }) } },
        ],
      }),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  for (const name of ["Qwen4-35B-A3B", "/weights/Qwen3.8-27B-IQ4_XS.gguf"]) {
    model = name;
    const worker = await localSwarmWorker("http://127.0.0.1:" + server.address().port);
    assert.equal(worker.contextTokens, 8192);
    const response = await worker.generate({
      messages: [{ role: "user", content: "write module" }],
      maxTokens: 990,
      thinking: 247,
      seed: 1,
    });
    assert.equal(response.finish, "stop");
  }
  assert.equal(calls[0].reasoning_effort, "high");
  assert.equal(Object.hasOwn(calls[1], "reasoning_effort"), false);
  for (const c of calls) {
    assert.equal(c.reasoning_budget_tokens, 247);
    assert.equal(c.response_format.type, "json_schema");
    assert.equal(c.response_format.json_schema.strict, true);
  }
});

test("a shared integration example reaches every owner and changing it invalidates reuse", async t => {
  const fx = fixture(t);
  const seen = [];
  const worker = client(async call => {
    seen.push(call.messages[1].content);
    return reply(owner(call));
  });
  for (const [index, example] of ["use offsets 1..2", "use offsets 2..4"].entries()) {
    const plan = JSON.parse(fs.readFileSync(fx.file));
    fs.writeFileSync(fx.file, JSON.stringify({ ...plan, sharedExample: example }));
    const result = await runFactorySwarm({ ...fx, worker, verifier: async () => passed,
      jobId: "shared-" + index, reuseFrom: index ? "shared-0" : undefined });
    assert.equal(result.generatedCalls, 3);
    assert.ok(seen.splice(0).every(prompt => prompt.includes(example)));
  }
});

test("a planner proposal has usable test filenames and rejects an impossible owner graph", async () => {
  const module = { id: "delivery", brief: "Deliver the result", handoff: "send(value)", handoffExample: "assert.equal(api.send(3), 3);", dependsOn: [] };
  const worker = client(async ({messages}) => {
    assert.match(messages[1].content, /Deliver one result/);
    return { finish: "stop", content: JSON.stringify({ sharedExample: {input: "3", operation: "send(3)", expected: "delivers 3"}, modules: [module] }) };
  });
  const plan = await proposeSwarmPlan({ task: "Deliver one result", worker });
  assert.equal(plan.requirements, "Deliver one result");
  assert.match(plan.modules[0].brief, /send\(value\)/);
  assert.equal(plan.modules[0].test, "delivery.check.mjs");
  assert.equal(plan.releaseTest, "release.check.mjs");
  const pinned = await proposeSwarmPlan({ task: "Deliver one result", sharedExample: "send(7) delivers 7", worker });
  assert.equal(pinned.sharedExample, "send(7) delivers 7");
  module.dependsOn = ["delivery"];
  await assert.rejects(proposeSwarmPlan({ task: "Deliver one result", worker }), /cycle/);
});

test("the checks-dir CLI binds existing checks and its plan runs from another directory", async t => {
  const fx = fixture(t);
  const checks = path.join(fx.root, "public checks");
  fs.mkdirSync(checks);
  const publicCheck = [
    "import assert from 'node:assert/strict';",
    "import { resolve } from 'node:path';",
    "import { pathToFileURL } from 'node:url';",
    "const { read } = await import(pathToFileURL(resolve('meter.mjs')));",
    "assert.equal(read(7), 7); // owner check",
  ].join("\n");
  const releaseCheck = "import assert from 'node:assert/strict'; assert.fail('independent release sentinel');";
  const ownerFile = path.join(checks, "meter.check.mjs");
  const releaseFile = path.join(checks, "release.check.mjs");
  fs.writeFileSync(ownerFile, publicCheck);
  fs.writeFileSync(releaseFile, releaseCheck);
  const requests = [];
  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/slots") return res.end(JSON.stringify([{ id: 0 }]));
    if (req.url === "/v1/models") return res.end(JSON.stringify({data: [{id: "local-test"}]}));
    let body = "";
    for await (const part of req) body += part;
    requests.push(JSON.parse(body));
    res.end(JSON.stringify({choices: [{finish_reason: "stop", message: {content: JSON.stringify({
      ...(requests.at(-1).response_format.json_schema.schema.properties.sharedDirection
        ? {sharedDirection: "Show the reading and its unit together."} : {}),
      modules: [{id: "meter", brief: "Read measurements", handoff: "read(n)", dependsOn: [],
        test: "fake.check.mjs", handoffExample: "assert.fail('unexpected generated test');"}],
      releaseTest: "fake.check.mjs",
    })}}]}));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  let output = "", errors = "";
  const invoke = (...extra) => runFactoryCommand(["factory", "swarm", "plan", "Read measurements",
    "--checks-dir", "public checks", "--shared-example", "Read 7", "--endpoint", "http://127.0.0.1:" + server.address().port, ...extra],
    {cwd: fx.root, stdout: {write: text => { output += text; }}, stderr: {write: text => { errors += text; }}});
  const status = await invoke();
  assert.equal(status, 0, errors);
  assert.equal(requests.length, 1);
  const schema = requests[0].response_format.json_schema.schema;
  assert.deepEqual(schema.required, ["modules"]);
  assert.deepEqual(schema.properties.modules.items.properties.id.enum, ["meter"]);
  assert.equal("handoffExample" in schema.properties.modules.items.properties, false);
  assert.doesNotMatch(JSON.stringify(requests[0].messages), /independent release sentinel|owner check|handoffExample/);
  const plan = JSON.parse(output);
  assert.equal(plan.requirements, "Read measurements");
  assert.equal(plan.sharedExample, "Read 7");
  assert.equal(plan.modules[0].test, ownerFile);
  assert.equal(plan.releaseTest, releaseFile);
  assert.equal("handoffExample" in plan.modules[0], false);
  fs.writeFileSync(fx.file, output);
  const executed = [];
  const job = await runFactorySwarm({ ...fx, jobId: "operator-checks", worker: client(async () => reply("export const read = n => n;")),
    verifier: async (dir, _cmd, _ms, options) => {
      executed.push(checkName(options));
      const env = {...process.env};
      delete env.NODE_TEST_CONTEXT;
      const result = spawnSync(process.execPath, ["--test", options.readOnlyHostFiles[0]], {cwd: dir, env, encoding: "utf8"});
      return {pass: result.status === 0, status: result.status === 0 ? "pass" : "fail", detail: result.stdout};
    }});
  assert.deepEqual(executed, [publicCheck, releaseCheck]);
  assert.equal(job.status, "held");
  assert.equal(job.candidate, null);
  assert.equal(fs.readFileSync(ownerFile, "utf8"), publicCheck);
  assert.equal(fs.readFileSync(releaseFile, "utf8"), releaseCheck);
  assert.equal("publicReview" in plan, false);
  assert.equal("sharedDirection" in plan, false);
  const review = "The first reader could not tell which unit the number used.\n";
  fs.writeFileSync(path.join(fx.root, "review notes.txt"), review);
  output = "";
  assert.equal(await invoke("--review-file", "review notes.txt"), 0, errors);
  const reviewed = JSON.parse(output);
  assert.equal(reviewed.publicReview, review);
  assert.equal(reviewed.sharedDirection, "Show the reading and its unit together.");
  assert.equal(reviewed.modules[0].test, ownerFile);
  assert.equal(reviewed.releaseTest, releaseFile);
  assert.doesNotMatch(JSON.stringify(requests[1].messages), /independent release sentinel|owner check/);
});

test("a saved public review and coordinator direction reach every owner and both control reuse", async t => {
  const fx = fixture(t);
  const reviewFile = path.join(fx.root, "public-review.txt");
  const review = "\uFEFF  Reader notes — café ☕\r\nThe confirmation disappeared before it could be read.\r\n\r\n";
  fs.writeFileSync(reviewFile, review);
  const sharedDirection = "Keep the latest confirmation beside its input until the next submission.";
  const modules = fx.modules.map(m => ({id: m.id, brief: m.brief, handoff: "read(n)",
    dependsOn: m.dependsOn ?? [], handoffExample: "assert.equal(api.read(3), 3);"}));
  let plans = 0;
  const planner = client(async ({messages, responseSchema}) => {
    assert.ok(messages[1].content.includes("Public product review supplied by the operator:\n" + review));
    assert.ok(responseSchema.schema.required.includes("sharedDirection"));
    assert.match(messages[0].content, /actionable responsibilities in each owner's brief/);
    if (plans) assert.match(messages.at(-1).content, /sharedDirection/);
    return {finish: "stop", content: JSON.stringify({modules,
      sharedExample: {input: "3", operation: "read(3)", expected: "3"},
      publicReview: "replacement proposed by the worker",
      ...(plans++ ? {sharedDirection} : {}),
    })};
  });
  const base = await proposeSwarmPlan({task: "Read a measurement", reviewFile, worker: planner});
  assert.equal(plans, 2);
  assert.equal(base.publicReview, review);
  assert.equal(base.sharedDirection, sharedDirection);
  fs.unlinkSync(reviewFile);
  for (const m of modules) fs.writeFileSync(path.join(fx.root, m.id + ".check.mjs"), m.id);
  fs.writeFileSync(path.join(fx.root, base.releaseTest), "private release sentinel");
  const updated = {...base, publicReview: review + "Keep the unit visible.\n"};
  const changedDirection = {...updated, sharedDirection: "Align the input, unit and confirmation in reading order."};
  let prior;
  for (const [jobId, plan, expectedCalls] of [
    ["review-original", base, 3], ["review-reuse", base, 0],
    ["review-changed", updated, 3], ["direction-changed", changedDirection, 3],
  ]) {
    fs.writeFileSync(fx.file, JSON.stringify(plan));
    const seen = [];
    const worker = client(async call => {
      const prompt = call.messages[1].content;
      assert.ok(prompt.includes("Public product review supplied by the operator:\n" + plan.publicReview));
      assert.ok(prompt.includes("Shared product direction from the coordinator:\n" + plan.sharedDirection));
      assert.doesNotMatch(prompt, /private release sentinel/);
      seen.push(owner(call));
      return reply("export const read = n => n;");
    });
    const result = await runFactorySwarm({...fx, worker, verifier: async () => passed, jobId, reuseFrom: prior});
    assert.equal(result.status, "released");
    assert.equal(result.generatedCalls, expectedCalls);
    assert.deepEqual(seen.sort(), expectedCalls ? ["alpha", "beta", "join"] : []);
    prior = jobId;
  }
});

test("CLI owner feedback follows compatible owners through a reuse chain without editing the plan", async t => {
  const fx = fixture(t);
  const original = fs.readFileSync(fx.file);
  const prompts = [], checks = [];
  let httpCalls = 0;
  const server = createServer(async (req, res) => {
    httpCalls++;
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/slots") return res.end(JSON.stringify([{id: 0}]));
    if (req.url === "/v1/models") return res.end(JSON.stringify({data: [{id: "local-test"}]}));
    let body = "";
    for await (const part of req) body += part;
    const request = JSON.parse(body), id = owner(request);
    const source = "export const revision = " + JSON.stringify(id + "-" + (prompts.length + 1)) + ";";
    prompts.push({id, text: request.messages[1].content, source});
    res.end(JSON.stringify({choices: [{finish_reason: "stop", message: {content: JSON.stringify({source})}}]}));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  async function run(jobId, ...args) {
    let stdout = "", stderr = "";
    const from = prompts.length;
    const status = await runFactoryCommand(["factory", "swarm", "run", "plan.json", "--json", "--job-id", jobId,
      "--factory-home", fx.root, "--endpoint", "http://127.0.0.1:" + server.address().port, ...args], {
      cwd: fx.root, stdout: {write: s => { stdout += s; }}, stderr: {write: s => { stderr += s; }},
      verifier: async (dir, _cmd, _ms, opts) => {
        checks.push({jobId, check: checkName(opts), alpha: fs.existsSync(path.join(dir, "alpha.mjs"))
          ? fs.readFileSync(path.join(dir, "alpha.mjs"), "utf8") : null});
        return passed;
      },
    });
    return {status, stderr, job: stdout ? JSON.parse(stdout) : null, calls: prompts.slice(from)};
  }
  const a = "\uFEFF  Keep the current value visible.\r\n", b = "Return the unit with each value.\n";
  fs.writeFileSync(path.join(fx.root, "feedback.txt"), a);
  const targeted = id => ["--review-owner", id, "--review-file", "feedback.txt"];
  const base = await run("base");
  assert.equal(base.job.status, "released");
  const first = await run("first", "--reuse-from", "base", ...targeted("alpha"));
  assert.deepEqual(first.calls.map(c => c.id), ["alpha"]);
  assert.equal(first.calls[0].text.split("Owner feedback for alpha.mjs:\n" + a).length, 2);
  assert.ok(first.calls[0].text.includes("Previous implementation of your file:\n" + base.calls.find(c => c.id === "alpha").source));
  assert.deepEqual(first.job.reused.sort(), ["beta", "join"]);
  fs.writeFileSync(path.join(fx.root, "feedback.txt"), b);
  const second = await run("second", "--reuse-from", "first", ...targeted("beta"));
  assert.deepEqual(second.calls.map(c => c.id), ["beta"]);
  assert.deepEqual(second.job.reused.sort(), ["alpha", "join"]);
  assert.equal(second.calls[0].text.split(b).length, 2);
  assert.ok(!second.calls[0].text.includes(a));
  assert.ok(checks.some(c => c.jobId === "second" && c.check === "join" && c.alpha === first.calls[0].source));
  assert.ok(checks.some(c => c.jobId === "second" && c.check === "hidden final sentinel" && c.alpha === first.calls[0].source));
  const notes = id => JSON.parse(fs.readFileSync(path.join(fx.root, "swarm", id, "owner-reviews.json")));
  assert.equal(notes("second").alpha.review, a);
  assert.equal(notes("second").beta.review, b);
  const same = await run("same", "--reuse-from", "second", ...targeted("beta"));
  assert.equal(same.job.generatedCalls, 0);
  const replacement = "Put units first.\n";
  fs.writeFileSync(path.join(fx.root, "feedback.txt"), replacement);
  const revised = await run("revised", "--reuse-from", "same", ...targeted("beta"));
  assert.deepEqual(revised.calls.map(c => c.id), ["beta"]);
  assert.equal(revised.calls[0].text.split(replacement).length, 2);
  assert.ok(!revised.calls[0].text.includes(b));
  fs.writeFileSync(path.join(fx.root, "alpha.check"), "changed public fixture");
  const changed = await run("changed", "--reuse-from", "revised");
  assert.deepEqual(changed.calls.map(c => c.id), ["alpha"]);
  assert.ok(!changed.calls[0].text.includes(a));
  assert.deepEqual(Object.keys(notes("changed")), ["beta"]);
  const before = httpCalls;
  for (const [args, error] of [
    [targeted("absent"), /unknown --review-owner absent/],
    [["--review-owner", "alpha"], /together/],
    [["--review-file", "feedback.txt"], /together/],
    [["--review-owner", "alpha", "--review-file", "missing.txt"], /missing\.txt/],
  ]) {
    const rejected = await run("invalid", ...args);
    assert.equal(rejected.status, 2);
    assert.match(rejected.stderr, error);
  }
  assert.equal(httpCalls, before);
  assert.equal(fs.existsSync(path.join(fx.root, "swarm", "invalid")), false);
  assert.deepEqual(fs.readFileSync(fx.file), original);
});

test("a targeted owner sees static public shapes of verified injected peers and regenerates when those shapes change", async t => {
  const fx = fixture(t);
  fx.modules.pop(); // Two independent modules supplied to one another by their caller.
  fx.savePlan();
  const label = "Public exports from accepted peers";
  const reviewFile = path.join(fx.root, "owner-note.txt");
  const note = "Preserve the supplied labels.\n";
  fs.writeFileSync(reviewFile, note);
  const executionMarker = path.join(fx.root, "peer-was-executed");
  const data = [
    "import {writeFileSync} from 'node:fs'; writeFileSync(" + JSON.stringify(executionMarker) + ", 'executed');",
    "const privateValue = 'unpublished-marker';",
    "export const STATES = {open: ['first-copy'], closed: ['last-copy']};",
    "export const ACTIONS = Object.freeze({next: {name: 'name-copy', detail: 'detail-copy'}, back: {name: 'other-copy'}});",
    "function privateImpl(key = privateValue) { return privateValue + key; }",
    "export { privateImpl as describe };",
  ].join("\n");
  let producer = data;
  async function run(jobId, reuseFrom, target) {
    const prompts = new Map();
    const worker = client(async call => {
      const id = owner(call);
      prompts.set(id, call.messages[1].content);
      return reply(id === "alpha" ? producer : "export const render = value => String(value);");
    });
    const result = await runFactorySwarm({...fx, worker, verifier: async () => passed, jobId, reuseFrom,
      ...(target ? {reviewOwner: target, reviewFile} : {})});
    assert.equal(result.status, "released");
    return {prompts, result};
  }
  const base = await run("peers-base");
  for (const prompt of base.prompts.values()) assert.ok(!prompt.includes(label));
  const first = await run("peers-consumer", "peers-base", "beta");
  assert.deepEqual([...first.prompts.keys()], ["beta"]);
  const prompt = first.prompts.get("beta");
  assert.ok(prompt.includes(label));
  assert.match(prompt, /alpha\.mjs\nSTATES: \{open: string\[\], closed: string\[\]\}/);
  assert.match(prompt, /ACTIONS: \{next: \{name: string, detail: string\}, back: \{name: string\}\}/);
  assert.match(prompt, /describe\(key\?\)/);
  assert.doesNotMatch(prompt, /privateImpl|privateValue|unpublished-marker|first-copy|last-copy|name-copy|detail-copy|hidden final sentinel/);
  const attempt = JSON.parse(fs.readFileSync(path.join(fx.root, "swarm/peers-consumer/attempts/beta-1.json")));
  assert.deepEqual(attempt.dependencies, {});
  assert.equal((await run("peers-same", "peers-consumer", "beta")).result.generatedCalls, 0);
  producer = data.replace("first-copy", "revised-first-copy");
  await run("peers-values", "peers-same", "alpha");
  assert.equal((await run("peers-same-shape", "peers-values", "beta")).result.generatedCalls, 0);
  producer += "\nexport const UNITS = ['private-unit-copy'];";
  fs.writeFileSync(reviewFile, "Return the supported units.");
  const revised = await run("peers-producer", "peers-same-shape", "alpha");
  assert.deepEqual(revised.result.reused, ["beta"]);
  fs.writeFileSync(reviewFile, note);
  const changed = await run("peers-new-shape", "peers-producer", "beta");
  assert.deepEqual([...changed.prompts.keys()], ["beta"]);
  assert.match(changed.prompts.get("beta"), /UNITS: string\[\]/);
  assert.doesNotMatch(changed.prompts.get("beta"), /private-unit-copy/);
  fx.modules[0].brief = "Changed public data assignment";
  fx.savePlan();
  const stale = await run("peers-stale", "peers-new-shape", "beta");
  assert.ok(!stale.prompts.get("beta").includes(label));
  fx.modules[0].brief = "alpha API";
  fx.savePlan();
  // A well-formed blob with the right filename and hash still needs a released station.
  const file = path.join(fx.root, "swarm/peers-base/owners/alpha.json");
  const receipt = JSON.parse(fs.readFileSync(file)), substitute = "export const NEVER_ACCEPTED = 3;";
  receipt.artifactRef = new FactoryStore(fx.root).putEvidence({file: "alpha.mjs", source: substitute});
  receipt.sourceHash = createHash("sha256").update(substitute).digest("hex");
  fs.writeFileSync(file, JSON.stringify(receipt));
  const unaccepted = await run("peers-unaccepted", "peers-base", "beta");
  assert.doesNotMatch(unaccepted.prompts.get("beta"), /Public exports from accepted peers|NEVER_ACCEPTED/);
  assert.equal(fs.existsSync(executionMarker), false);
});

test("a targeted review can edit the accepted file first, recheck it, and reuse the unchanged assignment", async t => {
  const fx = fixture(t);
  fx.modules.splice(1);
  fx.savePlan();
  const original = "export const label = 'old label';\nexport const stable = value => value.toUpperCase();\n";
  const revised = original.replace("old label", "new label");
  const regressed = original.replace("toUpperCase", "toLowerCase");
  const feedback = "Clarify the label and preserve the existing behavior.";
  const reviewFile = path.join(fx.root, "feedback.txt");
  fs.writeFileSync(reviewFile, feedback);
  const script = [
    "import assert from 'node:assert/strict';",
    "import {resolve} from 'node:path'; import {pathToFileURL} from 'node:url';",
    "const api = await import(pathToFileURL(resolve('alpha.mjs')));",
    "assert.equal(api.stable('ok'), 'OK'); assert.ok(api.label.endsWith('label'));",
  ].join("\n");
  fs.writeFileSync(path.join(fx.root, "alpha.check"), script);
  fs.writeFileSync(path.join(fx.root, "final.check"), script + "\n// release");
  let model = "Qwen4-35B", mode = "base";
  const requests = [], verified = [];
  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/slots") return res.end(JSON.stringify([{id: 0}]));
    if (req.url === "/v1/models") return res.end(JSON.stringify({data: [{id: model}]}));
    let body = "";
    for await (const part of req) body += part;
    const call = JSON.parse(body);
    requests.push(call);
    const patch = call.response_format.json_schema.name === "module_repair";
    let result = {source: mode === "base" ? original : revised};
    if (patch) {
      const edit = mode === "regression"
        ? {before: "toUpperCase", after: "toLowerCase"}
        : {before: mode === "unmatched" ? "missing anchor" : "old label", after: mode === "noop" ? "old label" : "new label"};
      result = {diagnosis: "Clarify the label", edits: [edit]};
    }
    else if (mode === "noop") result = {};
    res.end(JSON.stringify({choices: [{finish_reason: "stop", message: {content: JSON.stringify(result)}}]}));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  async function run(jobId, args) {
    let output = "", error = "";
    const start = requests.length, checkStart = verified.length;
    const status = await runFactoryCommand(["factory", "swarm", "run", "plan.json", "--factory-home", fx.root,
      "--endpoint", "http://127.0.0.1:" + server.address().port, "--job-id", jobId, "--json", ...args], {
      cwd: fx.root, stdout: {write: s => { output += s; }}, stderr: {write: s => { error += s; }},
      verifier: async (dir, _cmd, _ms, opts) => {
        verified.push(fs.readFileSync(path.join(dir, "alpha.mjs"), "utf8"));
        return runFixtureCheck(dir, opts);
      },
    });
    return {status, error, job: output && JSON.parse(output), calls: requests.slice(start), checked: verified.slice(checkStart)};
  }
  const base = await run("edit-base", []);
  const options = id => ["--review-edits", "--review-owner", "alpha", "--review-file", "feedback.txt", "--reuse-from", id];
  mode = "edit";
  const good = await run("edit-good", options("edit-base"));
  assert.equal(good.status, 0, good.error);
  assert.deepEqual(good.checked, [revised, revised]);
  assert.equal(good.calls.length, 1);
  assert.equal(good.calls[0].response_format.json_schema.name, "module_repair");
  assert.ok(good.calls[0].messages[1].content.includes(original));
  assert.ok(good.calls[0].messages[1].content.includes(feedback));
  assert.doesNotMatch(JSON.stringify(good.calls[0].messages), /reported failure|failed its public check|Return the complete file/i);
  const record = JSON.parse(fs.readFileSync(path.join(fx.root, "swarm/edit-good/attempts/alpha-1.json")));
  assert.equal(record.reviewEditBaseRef, base.job.owners.alpha.artifactRef);
  const same = await run("edit-same", options("edit-good"));
  assert.deepEqual(same.job.reused, ["alpha"]);
  assert.equal(same.calls.length, 0);
  assert.deepEqual(same.checked, [revised, revised]);
  mode = "unmatched";
  const fallback = await run("edit-fallback", options("edit-base"));
  assert.equal(fallback.status, 0, fallback.error);
  assert.deepEqual(fallback.calls.map(c => c.response_format.json_schema.name), ["module_repair", "module_source"]);
  assert.match(fallback.calls[1].messages[1].content, /could not be applied \(unmatched-repair\)/);
  assert.ok(fallback.calls[1].messages[1].content.includes(original));
  assert.deepEqual(fallback.checked, [revised, revised]);
  mode = "regression";
  const repaired = await run("edit-regression", options("edit-base"));
  assert.equal(repaired.status, 0, repaired.error);
  assert.deepEqual(repaired.calls.map(c => c.response_format.json_schema.name), ["module_repair", "module_source"]);
  assert.match(repaired.calls[1].messages[1].content, /failed its public check/);
  assert.deepEqual(repaired.checked, [regressed, revised, revised]);
  mode = "noop";
  const held = await run("edit-held", options("edit-base"));
  assert.equal(held.job.status, "held");
  assert.equal(held.calls.length, 2);
  assert.match(held.calls[1].messages[1].content, /unchanged-repair/);
  assert.deepEqual(held.checked, []);
  assert.equal(fs.readFileSync(path.join(base.job.candidate, "alpha.mjs"), "utf8"), original);
  for (const [args, reason] of [
    [["--review-edits"], /requires --review-owner.*--reuse-from/],
    [options("edit-held"), /requires a verified, accepted alpha\.mjs/],
  ]) {
    const rejected = await run("edit-invalid", args);
    assert.equal(rejected.status, 2);
    assert.match(rejected.error, reason);
    assert.equal(rejected.calls.length, 0);
  }
  model = "other-worker";
  const unsupported = await run("edit-unsupported", options("edit-base"));
  assert.equal(unsupported.status, 2);
  assert.match(unsupported.error, /worker that supports exact text edits/);
  assert.equal(unsupported.calls.length, 0);
});

test("public reviews reject empty, oversized, invalid UTF-8 and incomplete saved review context", async t => {
  const fx = fixture(t);
  const file = path.join(fx.root, "review-file.txt");
  const worker = client(() => assert.fail("invalid review must fail before generation"));
  for (const [bytes, error] of [
    ["  \r\n", /nonempty/], [Buffer.alloc(16385, 97), /16384 bytes/], [Buffer.from([0xff]), /valid UTF-8/],
  ]) {
    fs.writeFileSync(file, bytes);
    await assert.rejects(proposeSwarmPlan({task: "Read a measurement", reviewFile: file, worker}), error);
  }
  await assert.rejects(proposeSwarmPlan({task: "Read a measurement", reviewFile: fx.root, worker}), /regular file/);
  const plan = JSON.parse(fs.readFileSync(fx.file));
  for (const [context, error] of [
    [{publicReview: "Keep confirmation visible."}, /sharedDirection/],
    [{sharedDirection: "Keep confirmation visible."}, /publicReview/],
    [{publicReview: "Readability.", sharedDirection: "a".repeat(1201)}, /1200 characters/],
  ]) {
    fs.writeFileSync(fx.file, JSON.stringify({...plan, ...context}));
    await assert.rejects(runFactorySwarm({...fx, worker}), error);
  }
});

test("checks-dir rejects missing checks and incompatible reference validation", async t => {
  const fx = fixture(t);
  const options = {task: "Read measurements", checksDir: fx.root};
  const unused = client(() => assert.fail("preflight should precede inference"));
  await assert.rejects(proposeSwarmPlan({...options, referenceModule: "meter.mjs", worker: unused}), /cannot be combined/);
  await assert.rejects(proposeSwarmPlan({...options, worker: unused}), /release\.check\.mjs/);
  fs.writeFileSync(path.join(fx.root, "release.check.mjs"), "export {};");
  await assert.rejects(proposeSwarmPlan({...options, worker: unused}), /<owner>\.check\.mjs/);
  fs.writeFileSync(path.join(fx.root, "meter.check.mjs"), "export {};");
  let calls = 0;
  const worker = client(async () => {
    calls++;
    return {finish: "stop", content: JSON.stringify({modules: [
      {id: "missing", brief: "Read measurements", handoff: "read(n)", dependsOn: []},
    ]})};
  });
  await assert.rejects(proposeSwarmPlan({...options, worker}), /missing\.check\.mjs/);
  assert.equal(calls, 2);
});

test("checks-dir names every omitted owner on retry and accepts only the complete owner set", async t => {
  const fx = fixture(t);
  const ids = ["reader", "normalizer", "writer"];
  for (const id of [...ids, "release"]) fs.writeFileSync(path.join(fx.root, id + ".check.mjs"), "export {};");
  const options = {task: "Read, normalize and write measurements", checksDir: fx.root};
  const response = owners => ({finish: "stop", content: JSON.stringify({
    modules: owners.map(id => ({id, brief: id, handoff: id + "()", dependsOn: []})),
  })});
  let calls = 0;
  const worker = client(async ({messages, responseSchema}) => {
    const modules = responseSchema.schema.properties.modules;
    assert.equal(modules.minItems, 3);
    assert.equal(modules.maxItems, 3);
    if (++calls === 1) return response(["reader", "reader", "reader"]);
    assert.match(messages.at(-1).content, /missing required owners: normalizer, writer/i);
    return response(ids);
  });
  const plan = await proposeSwarmPlan({...options, worker});
  assert.equal(calls, 2);
  assert.deepEqual(plan.modules.map(m => m.id), ids);
  await assert.rejects(proposeSwarmPlan({...options, worker: client(async () => response(ids.slice(0, 2)))}),
    /attempt 2: .*missing required owners: writer/i);
  await assert.rejects(proposeSwarmPlan({...options, worker: client(async () => response([...ids, "writer"]))}),
    /duplicate module id/);
});

test("checks-dir supports 16 owners and rejects a larger directory before inference", async t => {
  const fx = fixture(t);
  fs.writeFileSync(path.join(fx.root, "release.check.mjs"), "export {};");
  const ids = Array.from({length: 16}, (_, i) => "measurement-reporter-" + i);
  for (const id of ids) fs.writeFileSync(path.join(fx.root, id + ".check.mjs"), "export {};");
  const options = {task: "Process measurements", checksDir: fx.root};
  let calls = 0;
  const worker = client(async ({messages}) => {
    const owners = ++calls === 1 ? [] : ids;
    if (calls === 2) for (const id of ids) assert.ok(messages.at(-1).content.includes(id));
    return {finish: "stop", content: JSON.stringify({modules: owners.map(id => ({id, brief: id, handoff: "read()", dependsOn: []}))})};
  });
  assert.equal((await proposeSwarmPlan({...options, worker})).modules.length, 16);
  fs.writeFileSync(path.join(fx.root, "one-more.check.mjs"), "export {};");
  await assert.rejects(proposeSwarmPlan({...options,
    worker: client(() => assert.fail("inference cannot fit the owner set"))}), /17.*16/);
});

test("an unpaired Unicode surrogate in a generated example is rejected and retried", async () => {
  let calls = 0;
  const worker = client(async () => ({ finish: "stop", content: JSON.stringify({
    sharedExample: {input: ++calls === 1 ? String.fromCharCode(0xde00) : "a🦊z", operation: "replace the fox", expected: "aQz"},
    modules: [{id: "edit", brief: "Edit a string", handoff: "edit(text)", handoffExample: "assert.equal(api.edit('Q'), 'Q');", dependsOn: []}],
  }) }));
  const plan = await proposeSwarmPlan({ task: "Replace the fox with Q", worker });
  assert.equal(calls, 2);
  assert.match(plan.sharedExample, /a🦊z/);
});

test("a truncated planner response gets one fresh attempt with a larger profile-capped allowance", async () => {
  const proposal = JSON.stringify({
    sharedExample: {input: "3", operation: "echo", expected: "3"},
    modules: [{id: "echo", brief: "Repeat a value", handoff: "echo(n)", dependsOn: [],
      handoffExample: "assert.equal(api.echo(3), 3);"}],
  });
  const requests = [];
  const worker = { ...client(async call => {
    requests.push(call);
    if (requests.length === 1) return {finish: "length", content: proposal,
      usage: {prompt_tokens: 1500, completion_tokens: call.maxTokens}};
    assert.doesNotMatch(JSON.stringify(call.messages), /assert\.equal\(api\.echo/);
    return {finish: "stop", content: proposal};
  }), model: "Qwen4-35B", contextTokens: 65536 };
  const plan = await proposeSwarmPlan({ task: "Repeat a value", worker });
  assert.equal(plan.modules[0].id, "echo");
  assert.deepEqual(requests.map(c => c.maxTokens), [4096, 8192]);
  assert.ok(requests[1].timeoutMs > requests[0].timeoutMs);
  assert.ok(requests[1].thinking <= requests[0].thinking);
});

test("a failed retry reports both causes and token counts and respects measured slot space", async () => {
  for (const [reply, expected] of [
    [{finish: "length", content: "partial"}, /output limit/],
    [{finish: "stop", content: " \n"}, /empty/],
    [{finish: "stop", content: "{broken"}, /invalid JSON/],
    [{finish: "error", content: ""}, /finish_reason=error/],
    [new Error("request timed out"), /attempt 2 request failed: request timed out/],
  ]) {
    let calls = 0;
    const worker = { ...client(async call => {
      if (++calls === 1) return {finish: "stop", content: JSON.stringify({
        sharedExample: {input: "3", operation: "echo", expected: "3"},
        modules: [{id: "echo", brief: "Repeat", handoff: "echo(n)", dependsOn: [],
          handoffExample: "assert.equal(api.echo(missingFixture), 3);"}],
      }), usage: {prompt_tokens: 4200, completion_tokens: 485}};
      assert.ok(call.maxTokens > 0 && call.maxTokens < 800);
      assert.ok(call.thinking < call.maxTokens);
      if (reply instanceof Error) throw reply;
      return {...reply, usage: {prompt_tokens: 4310, completion_tokens: 405}};
    }), model: "Qwen4-35B", contextTokens: 5000 };
    await assert.rejects(proposeSwarmPlan({ task: "Repeat a value", worker }), error => {
      assert.match(error.message, expected);
      if (!(reply instanceof Error)) assert.match(error.message, /completion_tokens=405/);
      assert.match(error.message, /missingFixture/);
      assert.match(error.message, /prompt_tokens=4200/);
      return true;
    });
    assert.equal(calls, 2);
  }
});

test("the planner identifies missing fixtures for each owner and accepts self-contained examples on retry", async () => {
  const missing = [
    "assert.deepEqual(api.summarize(samples), [4]);",
    "assert.equal(api.format(report, { type: 'short' }), '4');",
  ];
  const valid = [
    "const samples = [{ count: 4 }]; const counts = samples.map(({ count: n }) => Math.max(0, n)); assert.deepEqual(api.summarize(samples), counts);",
    "const [report] = await Promise.resolve([{ type: 'short', count: 4 }]); assert.equal(api.format(report, { type: 'short' }), String(report.count));",
  ];
  let calls = 0;
  const worker = client(async ({ messages }) => {
    if (calls) {
      const feedback = messages.at(-1).content;
      assert.match(feedback, /summary[^\n]*\bsamples\b/);
      assert.match(feedback, /format[^\n]*\breport\b/);
      assert.ok(feedback.length < 1000);
    }
    const examples = calls++ ? valid : missing;
    const modules = ["summary", "format"].map((id, i) => ({
      id, brief: id, handoff: ["summarize(samples)", "format(report, options)"][i],
      dependsOn: [], handoffExample: examples[i],
    }));
    return { finish: "stop", content: JSON.stringify({
      modules, sharedExample: { input: "one sample", operation: "summarize and format", expected: "4" },
    }) };
  });
  const plan = await proposeSwarmPlan({ task: "Summarize measurements and format a report", worker });
  assert.equal(calls, 2);
  assert.deepEqual(plan.modules.map(m => m.handoffExample), valid);
});

test("a changed assignment supplies only that owner's verified source for fresh generation", async t => {
  const fx = fixture(t);
  const worker = client(async call => reply("previous-" + owner(call)));
  const verifier = async () => passed;
  await runFactorySwarm({ ...fx, worker, verifier, jobId: "old-contract" });
  fx.modules[0].brief += " Handle retry.";
  fx.savePlan();
  const result = await runFactorySwarm({ ...fx, worker, verifier, jobId: "new-contract", reuseFrom: "old-contract" });
  const attempt = JSON.parse(fs.readFileSync(path.join(fx.root, "swarm/new-contract/attempts/alpha-1.json")));
  assert.match(attempt.messages[1].content, /Previous implementation of your file:\nprevious-alpha/);
  assert.doesNotMatch(attempt.messages[1].content, /previous-beta/);
  assert.ok(!result.reused.includes("alpha"));
  assert.equal(result.status, "released");
});

test("an executable handoff holds its producer before dependent work, and a verified example reaches the consumer", async t => {
  const fx = fixture(t);
  const example = "assert.equal(api.deliver('q'), 'q');";
  fx.modules[0].handoff = "deliver(value) -> same value";
  fx.modules[0].handoffExample = example;
  fx.savePlan();
  let broken = true;
  const worker = client(async call => reply(owner(call)));
  const verifier = async (_dir, _cmd, _ms, opts) => {
    const script = checkName(opts);
    return script.includes(example) && broken ? { ...failed, detail: "wrong callback argument" } : passed;
  };
  const first = await runFactorySwarm({ ...fx, worker, verifier, jobId: "bad-handoff" });
  assert.equal(first.status, "held");
  assert.deepEqual(first.held, { alpha: "test-failed" });
  assert.deepEqual(first.waiting, ["join"]);
  const attempts = (id, name) => JSON.parse(fs.readFileSync(path.join(fx.root, "swarm", id, "attempts", name + ".json")));
  const firstAttempt = attempts("bad-handoff", "alpha-1");
  assert.match(firstAttempt.messages[1].content, /Your exported interface in alpha.mjs:\ndeliver\(value\)/);
  assert.equal(firstAttempt.check.pass, true);
  assert.equal(firstAttempt.handoffCheck.pass, false);
  const retry = attempts("bad-handoff", "alpha-2").messages[1].content;
  assert.match(retry, /executable handoff failed[\s\S]*wrong callback argument/);
  assert.ok(retry.includes(example));
  broken = false;
  const fixed = await runFactorySwarm({ ...fx, worker, verifier, jobId: "good-handoff", reuseFrom: "bad-handoff" });
  assert.equal(fixed.status, "released");
  assert.ok(attempts("good-handoff", "join-1").messages[1].content.includes(example));
  fx.modules[0].handoffExample = "assert.equal(api.deliver('r'), 'r');";
  fx.savePlan();
  const changed = await runFactorySwarm({ ...fx, worker, verifier, jobId: "changed-example", reuseFrom: "good-handoff" });
  assert.deepEqual(changed.reused, ["beta"]);
  assert.equal(changed.generatedCalls, 2);
});

test("a malformed or assertion-free public example is rejected before workers run", async t => {
  const fx = fixture(t);
  for (const body of ["api.(", "const output = api.run();", "assert.equal(1, 1);"]) {
    fx.modules[0].handoffExample = body;
    fx.savePlan();
    await assert.rejects(runFactorySwarm({ ...fx, worker: client(() => assert.fail()) }), /handoffExample/);
  }
  assert.deepEqual(new FactoryStore(fx.root).list(), []);
});

test("saved handoffs reject out-of-scope callbacks, block locals and assignment targets before dispatch", async t => {
  const fx = fixture(t);
  globalThis.swarmControllerSample = 4;
  t.after(() => { delete globalThis.swarmControllerSample; });
  for (const [example, name] of [
    ["api.rows.map(({value}) => value); assert.equal(value, 2);", "value"],
    ["{ const rows = api.rows; } assert.equal(rows.length, 1);", "rows"],
    ["({ count: total } = api.report()); assert.ok(true);", "total"],
    ["const read = (n = fallback) => { var fallback = 2; return n; }; assert.equal(api.read(), read());", "fallback"],
    ["assert.equal(api.read(), arguments.length);", "arguments"],
    ["assert.equal(api.read(), swarmControllerSample);", "swarmControllerSample"],
  ]) {
    fx.modules[0].handoffExample = example;
    fx.savePlan();
    await assert.rejects(runFactorySwarm({ ...fx, worker: client(() => assert.fail()) }),
      new RegExp("handoffExample for alpha.*\\b" + name + "\\b"));
  }
  assert.deepEqual(new FactoryStore(fx.root).list(), []);
});

test("a repair can see its failed public fixture, while an identical release fixture stays private", async t => {
  const fx = fixture(t);
  const publicFixture = "observable public fixture";
  fs.writeFileSync(path.join(fx.root, "alpha.check"), publicFixture);
  fs.writeFileSync(path.join(fx.root, "beta.check"), "hidden final sentinel");
  const seen = new Set();
  const verifier = async (dir, _cmd, _ms, opts) => {
    const id = fs.readdirSync(dir)[0];
    if (fs.readdirSync(dir).length === 1 && !seen.has(id)) { seen.add(id); return failed; }
    return passed;
  };
  const job = await runFactorySwarm({ ...fx, worker: client(async c => reply(owner(c))), verifier, jobId: "public-failure" });
  assert.equal(job.status, "released");
  for (const id of ["alpha", "beta"]) {
    const attempt = JSON.parse(fs.readFileSync(path.join(fx.root, "swarm/public-failure/attempts", id + "-2.json")));
    if (id === "alpha") assert.ok(attempt.messages[1].content.includes(publicFixture));
    assert.doesNotMatch(attempt.messages[1].content, /hidden final sentinel/);
  }
});

test("an amended public check replays the accepted file and supplies any failure on the first repair call", async t => {
  const fx = fixture(t);
  fx.modules.splice(1);
  fx.savePlan();
  const check = path.join(fx.root, "alpha.check");
  const original = "export const double = n => n === 0 ? 1 : n * 2;";
  const corrected = "export const double = n => n * 2;";
  const imports = "import assert from 'node:assert/strict'; import {double} from './alpha.mjs';\n";
  fs.writeFileSync(check, imports + "assert.equal(double(2), 4);");
  fs.writeFileSync(path.join(fx.root, "final.check"), imports + "assert.equal(double(5), 10); // release only");
  const verifier = process.env.BANTAM_LIVE_SANDBOX_TEST === "1"
    ? undefined : (dir, _cmd, _ms, opts) => runFixtureCheck(dir, opts);
  const prompts = [];
  const worker = client(async call => {
    prompts.push(call.messages[1].content);
    return reply(prompts.length === 1 ? original : corrected);
  });
  const run = (jobId, reuseFrom) => runFactorySwarm({ ...fx, worker, verifier, jobId, reuseFrom });
  const initial = await run("initial");
  assert.equal(initial.status, "released");
  fs.appendFileSync(check, "\nassert.equal(double(3), 6);");
  const passing = await run("passing", "initial");
  assert.equal(passing.status, "released");
  assert.equal(passing.generatedCalls, 0);
  assert.equal(passing.owners.alpha.sourceHash, initial.owners.alpha.sourceHash);
  assert.equal(passing.owners.alpha.reuseMode, "changed-public-check");
  fs.appendFileSync(check, "\nassert.equal(double(0), 0);");
  const repaired = await run("repaired", "passing");
  assert.equal(repaired.status, "released");
  assert.equal(repaired.generatedCalls, 1);
  assert.deepEqual(repaired.reused, []);
  assert.match(prompts[1], /failed its public check/);
  assert.ok(prompts[1].includes(original));
  assert.ok(prompts[1].includes("assert.equal(double(0), 0)"));
  assert.ok(!prompts[1].includes("release only"));
  const receipt = path.join(fx.root, "swarm", "repaired", "owners", "alpha.json");
  const old = JSON.parse(fs.readFileSync(receipt));
  delete old.requirementsKey;
  fs.writeFileSync(receipt, JSON.stringify(old));
  fs.appendFileSync(check, "\nassert.equal(double(4), 8);");
  const legacy = await run("legacy", "repaired");
  assert.equal(legacy.status, "released");
  assert.equal(legacy.generatedCalls, 1);
  fx.modules[0].brief += " Updated instructions.";
  fx.savePlan();
  const changed = await run("changed", "legacy");
  assert.equal(changed.generatedCalls, 1);
  assert.ok(prompts.at(-1).includes("Updated instructions."));
});

test("resumed failed source is rechecked on matching inputs and repaired from the current failure", async t => {
  const fx = fixture(t);
  const calls = [];
  const broken = client(async c => reply(owner(c) === "alpha" ? "old wrong result" : owner(c)));
  const verifier = async (dir, _cmd, _ms, opts) =>
    checkName(opts) === "alpha" && fs.readFileSync(path.join(dir, "alpha.mjs"), "utf8") === "old wrong result"
      ? { ...failed, detail: "current callback result is missing" } : passed;
  const bad = await runFactorySwarm({ ...fx, worker: broken, verifier, jobId: "held-source" });
  assert.equal(bad.status, "held");
  assert.equal(bad.owners.alpha, undefined);
  const worker = client(async c => { calls.push(c); return reply(owner(c)); });
  const replay = await runFactorySwarm({ ...fx, worker, verifier, jobId: "repair-source", reuseFrom: "held-source" });
  assert.equal(replay.status, "released");
  const cached = JSON.parse(fs.readFileSync(path.join(fx.root, "swarm/repair-source/attempts/alpha-0.json")));
  assert.equal(cached.reuseMode, "failed-public-check");
  assert.equal(cached.check.pass, false);
  const prompt = calls.find(c => owner(c) === "alpha").messages[1].content;
  assert.match(prompt, /current callback result is missing/);
  assert.match(prompt, /Previous complete candidate:\nold wrong result/);
  assert.doesNotMatch(prompt, /hidden final sentinel/);
  calls.length = 0;
  fx.modules[0].brief += " new assignment";
  fx.savePlan();
  const changed = await runFactorySwarm({ ...fx, worker, verifier, jobId: "new-input", reuseFrom: "held-source" });
  assert.equal(changed.status, "released");
  assert.equal(fs.existsSync(path.join(fx.root, "swarm/new-input/attempts/alpha-0.json")), false);
  assert.doesNotMatch(calls.find(c => owner(c) === "alpha").messages[1].content, /old wrong result/);
});

test("an empty replacement preserves the last verified failure for the bounded edit turn", async t => {
  const fx = fixture(t);
  let alphaCalls = 0;
  const worker = { ...client(async call => {
    if (owner(call) !== "alpha") return reply(owner(call));
    alphaCalls++;
    if (alphaCalls === 1) return reply("value=0");
    if (alphaCalls === 2) return reply("");
    assert.equal(call.responseSchema.name, "module_repair");
    assert.match(call.messages[1].content, /Previous complete candidate:\nvalue=0/);
    assert.match(call.messages[1].content, /expected proper result/);
    return { finish: "stop", content: JSON.stringify({
      diagnosis: "Correct the default.", edits: [{before: "value=0", after: "value=1"}],
    }) };
  }), supportsRepairEdits: true };
  const checked = [];
  const verifier = async (dir, _command, _timeout, options) => {
    if (checkName(options) !== "alpha") return passed;
    const source = fs.readFileSync(path.join(dir, "alpha.mjs"), "utf8");
    checked.push(source);
    return source === "value=1" ? passed : failed;
  };
  const result = await runFactorySwarm({ ...fx, worker, verifier, jobId: "empty-replacement" });
  assert.equal(result.status, "released");
  assert.deepEqual(checked, ["value=0", "value=1"]);
  assert.equal(alphaCalls, 3);
});

test("a Qwen repair can apply unique original-source edits after two failed candidates", async t => {
  const fx = fixture(t);
  const original = "left=0; right=1;";
  const seen = [];
  const worker = { ...client(async call => {
    if (!call.responseSchema) return reply(owner(call) === "alpha" ? original : owner(call));
    assert.equal(call.responseSchema.name, "module_repair");
    assert.match(call.messages[1].content, /left=0; right=1;/);
    return { finish: "stop", content: JSON.stringify({diagnosis:"both values need correction", edits:[
      {before:"left=0", after:"left=123456"}, {before:"right=1", after:"right=2"},
    ]}) };
  }), supportsRepairEdits: true };
  const verifier = async (dir, _cmd, _ms, opts) => {
    if (checkName(opts) !== "alpha") return passed;
    const code = fs.readFileSync(path.join(dir,"alpha.mjs"), "utf8");
    seen.push(code);
    return code === "left=123456; right=2;" ? passed : failed;
  };
  const job = await runFactorySwarm({ ...fx, verifier, worker, jobId: "edit-repair" });
  assert.equal(job.status, "released");
  assert.deepEqual(seen, [original, original, "left=123456; right=2;"]);
  assert.equal(job.owners.alpha.attempt, 3);
});

test("unmatched, ambiguous and overlapping repairs leave the retained failed source intact", async t => {
  for (const [id, edits, issue] of [
    ["missing", [{before:"missing",after:"ok"}], "unmatched-repair"],
    ["ambiguous", [{before:"x",after:"ok"}], "unmatched-repair"],
    ["overlap", [{before:"xx",after:"ok"}, {before:"xxy",after:"ok"}], "overlapping-repair"],
  ]) {
    const fx = fixture(t);
    const worker = { ...client(async c => c.responseSchema
      ? {finish:"stop",content:JSON.stringify({diagnosis:"try editing",edits})} : reply("xxy")), supportsRepairEdits:true };
    let checks = 0;
    const verifier = async (_d,_c,_t,opts) => { if (checkName(opts) === "alpha") { checks++; return failed; } return passed; };
    const job = await runFactorySwarm({ ...fx, worker, verifier, jobId:id });
    assert.equal(job.held.alpha, issue);
    assert.equal(checks, 2);
    const saved = JSON.parse(fs.readFileSync(path.join(fx.root, "swarm", id, "repairs", "alpha.json")));
    assert.equal(new FactoryStore(fx.root).getEvidence(saved.artifactRef).source, "xxy");
    assert.equal(job.candidate, null);
  }
});

test("the planner corrects an example that observes a known-good module before its microtask", async t => {
  const fx = fixture(t);
  const referenceModule = path.join(fx.root, "queue.mjs");
  fs.writeFileSync(referenceModule, "export function later(cb) { queueMicrotask(cb); } // private-reference-marker");
  const examples = [
    "let delivered = false; api.later(() => { delivered = true; }); assert.equal(delivered, true);",
    "let delivered = false; api.later(() => { delivered = true; }); await Promise.resolve(); assert.equal(delivered, true);",
  ];
  let calls = 0;
  const worker = client(async ({messages,responseSchema}) => {
    assert.doesNotMatch(JSON.stringify(messages), /private-reference-marker/);
    if (calls) {
      assert.equal(responseSchema.name, "handoff_example");
      assert.equal(JSON.parse(messages.at(-1).content).failedExample, examples[0]);
      return {finish:"stop", content:JSON.stringify({handoffExample:examples[calls++]})};
    }
    const module = {id: "queue", brief:"Run the callback later", handoff:"later(cb)", dependsOn:[], handoffExample:examples[calls++]};
    return { finish: "stop", content: JSON.stringify({modules:[module], sharedExample:{input:"callback",operation:"later(cb)",expected:"called"}}) };
  });
  // Run the two fixed, test-authored examples in real Node so this also checks the executable wrapper.
  const verifier = async (dir, _cmd, _ms, options) => {
    assert.deepEqual(fs.readdirSync(dir), ["queue.mjs"]);
    assert.equal(options.shellSandbox, "docker");
    assert.equal(options.shellNetwork, false);
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, ["--test", options.readOnlyHostFiles[0]], { cwd:dir, encoding:"utf8", env });
    return {pass:result.status === 0, status:result.status === 0 ? "pass" : "fail", detail:result.stdout};
  };
  const plan = await proposeSwarmPlan({task:"Deliver asynchronously",referenceModule,worker,verifier});
  assert.equal(calls,2);
  assert.equal(plan.modules[0].handoffExample,examples[1]);
});

test("reconcile transfers verified files, rechecks dependent originals, and preserves the preferred passing candidate", async t => {
  const fx = fixture(t);
  const base = path.join(fx.root, "base"), peer = path.join(fx.root, "peer");
  for (const [dir, alpha, beta, join] of [[base, "bad", "base-b", "base-j"], [peer, "good", "bad", "peer-j"]]) {
    fs.mkdirSync(dir);
    for (const [id, source] of Object.entries({alpha, beta, join})) fs.writeFileSync(path.join(dir, id + ".mjs"), source);
  }
  let badFileReceipt = failed;
  const verifier = async (dir, _, __, options) => {
    const id = checkName(options);
    const value = name => fs.readFileSync(path.join(dir, name + ".mjs"), "utf8");
    if (id === "alpha" || id === "beta") return value(id) === "bad" ? badFileReceipt : passed;
    if (id === "join") return value("alpha") === "good" ? passed : failed;
    return value("alpha") === "good" && value("beta") === "base-b" ? passed : failed;
  };
  let output = "";
  const run = (first, second, dest) => runFactoryCommand(["factory", "swarm", "reconcile", "plan.json", first, second, "--output", dest, "--json"],
    {cwd:fx.root, env:{}, verifier, stdout:{write:v=>{output=v;}}, stderr:{write:v=>{output=v;}}});
  assert.equal(await run(base, peer, "review"), 0);
  const result = JSON.parse(output);
  assert.equal(result.strategy, "mixed");
  assert.deepEqual(result.adopted, ["alpha"]);
  assert.equal(result.checks.base.owners.join.check.pass, false);
  assert.equal(result.checks.mixed.owners.join.check.pass, true);
  assert.equal(fs.readFileSync(path.join(result.candidate, "join.mjs"), "utf8"), "base-j");
  assert.equal(fs.readFileSync(path.join(base, "alpha.mjs"), "utf8"), "bad");
  assert.equal(result.hashes.alpha, createHash("sha256").update("good").digest("hex"));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(fx.root, "review/result.json"))), result);
  assert.equal(await run(result.candidate, peer, "review-2"), 0);
  assert.equal(JSON.parse(output).strategy, "base");
  assert.deepEqual(Object.keys(JSON.parse(output).checks), ["base"]);
  for (const status of ["timeout", "output-limit"]) {
    badFileReceipt = { status, pass: false, detail: "verification limit reached" };
    assert.equal(await run(base, peer, status), 0);
    const limited = JSON.parse(output);
    assert.equal(limited.checks.base.owners.alpha.check.status, status);
    assert.equal(limited.checks.peer.owners.beta.check.status, status);
    assert.deepEqual(limited.adopted, ["alpha"]);
    assert.equal(limited.checks.mixed.release.pass, true);
  }
  badFileReceipt = { status: "interrupted", pass: false, detail: "stopped" };
  assert.equal(await run(base, peer, "cancelled"), 2);
  assert.equal(fs.existsSync(path.join(fx.root, "cancelled")), false);
  badFileReceipt = failed;
  assert.equal(await run(base, peer, "review"), 2);
  assert.match(output, /already exists/);
  assert.equal(await run(base, peer, path.join(base, "nested")), 2);
  fs.symlinkSync(path.join(peer, "alpha.mjs"), path.join(peer, "extra.mjs"));
  assert.equal(await run(base, peer, "invalid"), 2);
});

test("reconcile reads accepted owner files from finished jobs, including integration holds", async t => {
  const fx = fixture(t);
  const verifier = async (dir, _command, _timeout, options) => {
    const check = checkName(options);
    if (check === "hidden final sentinel")
      return fs.readFileSync(path.join(dir, "alpha.mjs"), "utf8") === "peer-alpha" ? passed : failed;
    if (check === "alpha" && fs.readFileSync(path.join(dir, "alpha.mjs"), "utf8") === "partial-alpha")
      return failed;
    return passed;
  };
  const build = jobId => runFactorySwarm({
    ...fx, jobId, verifier, worker: client(async call => reply(jobId + "-" + owner(call))),
  });
  const base = await build("base"), peer = await build("peer");
  assert.equal(base.status, "held");
  assert.equal(base.candidate, null);
  assert.equal(peer.status, "released");
  const dir = id => path.join(fx.root, "swarm", id);
  let output;
  const reconcile = (id, target) => runFactoryCommand(
    ["factory", "swarm", "reconcile", fx.file, dir(id), dir("peer"), "--output", target, "--json"],
    { cwd: fx.root, env: {}, verifier, stdout: {write: v => {output = v;}}, stderr: {write: v => {output = v;}} },
  );
  // The sidecar summary and editable candidate tree cannot override the released journal artifacts.
  fs.writeFileSync(path.join(dir("base"), "result.json"), "{}");
  fs.writeFileSync(path.join(peer.candidate, "alpha.mjs"), "changed after release");
  assert.equal(await reconcile("base", "handoff"), 0);
  const verified = JSON.parse(output);
  assert.equal(verified.strategy, "peer");
  assert.equal(fs.readFileSync(path.join(verified.candidate, "alpha.mjs"), "utf8"), "peer-alpha");
  assert.equal((await build("partial")).status, "held");
  assert.equal(await reconcile("partial", "no-partial"), 2);
  assert.match(output, /no accepted file for alpha/);
  const store = new FactoryStore(fx.root);
  store.create({jobId: "in-progress", routeRef: "route:swarm", initialProductRevision: "tree:initial"});
  fs.mkdirSync(dir("in-progress"));
  fs.writeFileSync(path.join(dir("in-progress"), "result.json"), "{}");
  assert.equal(await reconcile("in-progress", "no-running"), 2);
  assert.match(output, /has not finished/);
  fs.writeFileSync(store.blobs.pathFor(base.owners.alpha.artifactRef), "{}");
  assert.equal(await reconcile("base", "no-corrupt"), 2);
  assert.match(output, /hash mismatch/);
  for (const dest of ["no-partial", "no-corrupt"]) assert.equal(fs.existsSync(path.join(fx.root, dest)), false);
});

test("reconcile holds an incompatible combination and uses a complete peer only after release passes", async t => {
  const fx = fixture(t);
  fx.modules[0].handoffExample = 'assert.ok(api.value);';
  fx.savePlan();
  for (const dir of ["base", "peer"]) {
    fs.mkdirSync(path.join(fx.root, dir));
    for (const m of fx.modules) fs.writeFileSync(path.join(fx.root, dir, m.id + ".mjs"), dir);
  }
  let allowPeer = false, interrupted = false;
  const verifier = async (dir, _, __, options) => {
    const id = checkName(options);
    if (interrupted) return {status:"infrastructure",pass:false,detail:"Docker unavailable"};
    const get = name => fs.readFileSync(path.join(dir, name + ".mjs"), "utf8");
    if (id.includes('public handoff for alpha')) return get("alpha") === "peer" ? passed : failed;
    if (id === "hidden final sentinel") return allowPeer && get("join") === "peer" ? passed : failed;
    return passed;
  };
  let text = "";
  const execute = dest => runFactoryCommand(["factory","swarm","reconcile","plan.json","base","peer","--output",dest,"--json"],
    {cwd:fx.root,env:{},verifier,stdout:{write:v=>{text=v;}},stderr:{write:v=>{text=v;}}});
  assert.equal(await execute("held"), 1);
  const held = JSON.parse(text);
  assert.equal(held.candidate, null);
  assert.equal(held.checks.base.owners.alpha.handoff.pass, false);
  assert.equal(held.checks.mixed.release.pass, false);
  assert.deepEqual(fs.readdirSync(path.join(fx.root,"held")), ["result.json"]);
  allowPeer = true;
  assert.equal(await execute("fallback"), 0);
  assert.equal(JSON.parse(text).strategy, "peer");
  assert.deepEqual(JSON.parse(text).adopted.sort(), ["alpha","beta","join"]);
  interrupted = true;
  assert.equal(await execute("offline"), 2);
  assert.match(text, /infrastructure/);
  assert.equal(fs.existsSync(path.join(fx.root,"offline")), false);
});

test("reconcile can borrow a transitive dependency when both consumers fail, with a full release check", async t => {
  const fx = fixture(t);
  fx.modules[1].dependsOn = ["alpha"];
  fx.modules[2].dependsOn = ["beta"];
  fx.modules.push({ id: "spare", brief: "independent module", test: "spare.check" });
  fx.savePlan();
  for (const id of ["alpha", "beta", "spare"])
    fs.writeFileSync(path.join(fx.root, id + ".check"), `import { value } from './${id}.mjs'; import assert from 'node:assert/strict'; assert.ok(Number.isInteger(value));`);
  fs.writeFileSync(path.join(fx.root, "join.check"),
    "import { value } from './join.mjs'; import assert from 'node:assert/strict'; assert.equal(value, 5);");
  for (const arm of ["base", "peer"]) {
    const dir = path.join(fx.root, arm);
    fs.mkdirSync(dir);
    const peer = arm === "peer";
    fs.writeFileSync(path.join(dir, "alpha.mjs"), "export const value = " + (peer ? 2 : 1));
    fs.writeFileSync(path.join(dir, "beta.mjs"),
      "import { value as a } from './alpha.mjs'; export const value = a + " + (peer ? 9 : 3));
    fs.writeFileSync(path.join(dir, "join.mjs"), "export { value } from './beta.mjs';");
    fs.writeFileSync(path.join(dir, "spare.mjs"), "export const value = " + (peer ? 9 : 3));
  }
  async function run(output, expectedSpare) {
    fs.writeFileSync(path.join(fx.root, "final.check"),
      "import { value } from './spare.mjs'; import assert from 'node:assert/strict'; assert.equal(value, " + expectedSpare + ");");
    let text = "";
    const verifier = process.env.BANTAM_LIVE_SANDBOX_TEST === "1"
      ? undefined : (dir, _cmd, _ms, options) => runFixtureCheck(dir, options);
    const code = await runFactoryCommand(["factory", "swarm", "reconcile", fx.file, "base", "peer", "--output", output, "--json"],
      { cwd: fx.root, verifier, stdout: { write: v => { text += v; } } });
    return { code, result: JSON.parse(text) };
  }
  const held = await run("held-dependency", 9);
  assert.equal(held.code, 1);
  assert.equal(held.result.candidate, null);
  assert.deepEqual(held.result.checks.dependencyTrials.map(t => t.dependency), ["alpha", "beta"]);
  assert.equal(held.result.checks.dependencyTrials[0].verification.release.pass, false);
  const { code, result } = await run("recovered-dependency", 3);
  assert.equal(code, 0);
  assert.equal(result.strategy, "mixed");
  assert.deepEqual(result.adopted, ["alpha"]);
  assert.equal(result.checks.base.owners.join.check.pass, false);
  assert.equal(result.checks.peer.owners.join.check.pass, false);
  assert.equal(result.checks.mixed.release.pass, true);
  assert.equal(result.checks.dependencyTrials[0].consumer, "join");
});

test("tool owners receive the discovered capacity, private inputs and the verified dependency handoff", async t => {
  const fx = fixture(t);
  fx.modules[0].test = "final.check";
  fx.savePlan();
  const seen = new Set();
  const work = {
    model: "Qwen4-35B-A3B-TableFree", slots: 48, contextTokens: 8192,
    generate() { throw Error("unexpected structured worker"); },
  };
  const result = await runFactorySwarm({
    ...fx, slots: 2, agentLoop: true, worker: work, verifier: async () => passed,
    async runAgentOwner({ id, task, sources, publicCheck, capacity, contextWindow, onAction }) {
      assert.equal(capacity, 48);
      assert.equal(contextWindow, 8192);
      assert.doesNotMatch(task, /hidden final sentinel/);
      assert.equal(publicCheck, id === "alpha" ? null : id);
      assert.deepEqual([...sources.keys()], id === "join" ? ["alpha", "beta"] : []);
      if (id === "join") assert.equal(sources.get("alpha"), "export const alpha = 1;");
      onAction({turn: 1, action: {a: "write_file"}});
      seen.add(id);
      return { source: "export const " + id + " = 1;", cell: {status: "released", performance: null} };
    },
  });
  assert.equal(result.status, "released");
  assert.deepEqual(seen, new Set(["alpha", "beta", "join"]));
  assert.equal(result.ownerRuns, 3);
  const events = new FactoryStore(fx.root).load(result.jobId);
  assert.equal(events.filter(e => e.type === "station.telemetry" && e.payload.turn === 1).length, 3);
});

test("a held tool owner keeps its dependent waiting and the product held", async t => {
  const fx = fixture(t);
  const result = await runFactorySwarm({
    ...fx, agentLoop: true, worker: {model: "Qwen4-35B-A3B", slots: 2}, verifier: async () => passed,
    runAgentOwner: async ({id}) => ({source: id === "alpha" ? null : "export {};", cell: {performance: null}}),
  });
  assert.equal(result.status, "held");
  assert.deepEqual(result.held, {alpha: "agent-cell-held"});
  assert.deepEqual(result.waiting, ["join"]);
  assert.equal(result.candidate, null);
});

test("adaptive owner telemetry buffers only progress lines, retaining durable execution and release events",async t=>{
  const {LaneJournal}=await import('../src/journal.js');
  const fx=fixture(t);
  const append=LaneJournal.prototype.append;
  const recorded=[];
  t.mock.method(LaneJournal.prototype,'append',function(type,payload,opts){
    if (type==='factory.event') recorded.push([payload.event.type,opts?.durability??'strict']);
    return append.call(this,type,payload,opts);
  });
  const result=await runFactorySwarm({...fx,agentMode:'adaptive',agentLoop:true,
    worker:{model:"Qwen4-35B-A3B-Heretic",slots:2},verifier:async()=>passed,
    runAgentOwner:async({id,onAction})=>{
      onAction({turn:1,action:{a:'write_file',p:id+'.mjs'}});
      return {source:'export const '+id+'=0;',cell:{status:'released',performance:null}};
    }});
  assert.equal(result.status,'released');
  assert.deepEqual(recorded.filter(([,flag])=>flag==='deferred').map(([name])=>name),Array(3).fill('station.telemetry'));
  assert.equal(recorded.at(-1)[1],'strict');
  const store=new FactoryStore(fx.root);
  const journal=store.load(result.jobId);
  assert.equal(journal.length,recorded.length);
  for(const row of journal.filter(x=>x.type==='station.telemetry'))
    assert.equal(store.getEvidence(row.payload.artifactRef).action,'write_file');
});

test("owner replay co-locates disclosed tests only and never dismisses a failed batch", async t=>{
  for (const variant of ["public","private","fail","example","tooMany"]) {
    const fx=fixture(t);
    if(variant==="example") {
      fx.modules[0].handoffExample="assert.ok(api.alpha);";
      fx.savePlan();
    }
    const followUps=path.join(fx.root,"updates.json");
    const requests=Array.from({length:variant==="tooMany"?16:2},(_,i)=>{
      const file="step-"+i;
      fs.writeFileSync(path.join(fx.root,file),file);
      return {owner:"alpha",request:"Change "+i,test:file,public:variant!=="private"||i!==1};
    });
    fs.writeFileSync(followUps,JSON.stringify({schema:1,requests}));
    const seen=[];
    const result=await runFactorySwarm({...fx,agentMode:"adaptive",agentLoop:true,followUps,batchPublicChecks:true,
      worker:{model:"Qwen4-35B-A3B-Heretic",slots:2},
      async runAgentOwner({id}) {return {source:"export const "+id+"=1;",cell:{status:"released"}};},
      async verifier(dir,command,timeout,opts) {
        assert.equal(opts.shellNetwork,false);
        const files=opts.readOnlyHostFiles.map(name=>fs.readFileSync(name,"utf8"));
        seen.push(files);
        return files.includes("step-0")&&variant==="fail"?failed:passed;
      }});
    assert.equal(result.status,variant==="fail"?"held":"released");
    const includes=list=>seen.some(row=>JSON.stringify(row)===JSON.stringify(list));
    if (variant==="public" || variant==="fail") {
      assert.ok(includes(["alpha","step-0","step-1"]));
      assert.equal(includes(["alpha"]),false);
    } else {
      assert.ok(includes(["alpha"]));
      if (variant==="private") assert.ok(includes(["step-0"]) && includes(["step-1"]));
      else assert.ok(includes(requests.map(r=>r.test)));
    }
    assert.equal(includes(["hidden final sentinel"]),variant!=="fail");
    for(const row of seen) if(row.includes("hidden final sentinel"))assert.equal(row.length,1);
  }
});
