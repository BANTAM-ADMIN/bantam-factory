import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "node:http";
import { localSwarmWorker, proposeSwarmPlan, runFactorySwarm } from "../src/factory/swarm-cell.js";
import { FactoryStore } from "../src/factory/store.js";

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

test("a public repair prompt names independent failures even when only the last prints an assertion stack", async (t) => {
  const fx = fixture(t);
  const calls = [];
  const worker = client(async (call) => {
    calls.push(call);
    return reply(owner(call));
  });
  const detail = [
    "not ok 1 - settle the waiting caller",
    "  error: 'original promise timed out'",
    "not ok 2 - keep old callers after invalidation",
    "  error: 'old generation timed out'",
    "not ok 3 - preserve batch order",
    "  error: 'unexpected key order'",
    "  name: 'AssertionError'",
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
  assert.doesNotMatch(repair, /hidden final sentinel/);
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
    if (req.url === "/slots") return res.end(JSON.stringify([{ id: 0 }]));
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
  const module = { id: "delivery", brief: "Deliver the result", handoff: "send(value)", dependsOn: [] };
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

test("an unpaired Unicode surrogate in a generated example is rejected and retried", async () => {
  let calls = 0;
  const worker = client(async () => ({ finish: "stop", content: JSON.stringify({
    sharedExample: {input: ++calls === 1 ? String.fromCharCode(0xde00) : "a🦊z", operation: "replace the fox", expected: "aQz"},
    modules: [{id: "edit", brief: "Edit a string", handoff: "edit(text)", dependsOn: []}],
  }) }));
  const plan = await proposeSwarmPlan({ task: "Replace the fox with Q", worker });
  assert.equal(calls, 2);
  assert.match(plan.sharedExample, /a🦊z/);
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
