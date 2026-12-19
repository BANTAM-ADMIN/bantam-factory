import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { runSwarmPair } from "../src/factory/swarm-pair.js";
import { runFactoryCommand } from "../src/factory-cli.js";
import { enableReuseGuidance } from "./helpers/reuse-guidance.js";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-pair-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ids = ["alpha", "beta", "gamma"];
  const file = path.join(root, "plan.json"), acceptanceFile = path.join(root, "independent.test");
  const modules = ids.map(id => ({ id, brief: "Export value", test: id + ".test" }));
  for (const m of modules) fs.writeFileSync(path.join(root, m.test), "owner " + m.id);
  fs.writeFileSync(path.join(root, "integration.test"), "private release sentinel");
  fs.writeFileSync(acceptanceFile, "private acceptance sentinel");
  fs.writeFileSync(file, JSON.stringify({ schema: 1, modules, releaseTest: "integration.test" }));
  const verifier = async (dir, _command, _timeout, {readOnlyHostFiles}) => {
    const check = fs.readFileSync(readOnlyHostFiles[0], "utf8");
    let pass = true;
    if (check === "private acceptance sentinel") pass = fs.readFileSync(path.join(dir, "alpha.mjs"), "utf8") === "export const value = 1;";
    if (check.startsWith("owner ")) pass = fs.readFileSync(path.join(dir, check.slice(6) + ".mjs"), "utf8").includes("export const value");
    if (check === "assert unit value") {
      pass = fs.readFileSync(path.join(dir, "alpha.mjs"), "utf8") === "export const value = 1;";
      return { pass, status: pass ? "pass" : "fail", detail: pass ? "" : "ERR_ASSERTION: expected unit value" };
    }
    return { pass, status: pass ? "pass" : "fail", detail: check };
  };
  return { root, file, ids, acceptanceFile, verifier, jobId: "example" };
}

const code = value => "export const value = " + value + ";";
const stop = data => ({ finish: "stop", content: JSON.stringify(data) });
const ownerOf = request => /^Assigned file: ([a-z]+)\.mjs/.exec(request.messages[1].content)[1];

function usePlanAcceptance(fx) {
  const plan = JSON.parse(fs.readFileSync(fx.file));
  plan.acceptanceTest = path.basename(fx.acceptanceFile);
  fs.writeFileSync(fx.file, JSON.stringify(plan));
}

test("a pair uses the plan's independent test without exposing it to either writer", async t => {
  const fx = fixture(t);
  usePlanAcceptance(fx);
  const worker = { model: "test", slots: 4, generate: async request => {
    assert.doesNotMatch(JSON.stringify(request.messages), /private (release|acceptance) sentinel/);
    if (request.responseSchema?.name === "project_sources") return stop(Object.fromEntries(fx.ids.map(id => [id, code(1)])));
    return stop({ source: code(0) });
  } };
  const result = await runSwarmPair({ ...fx, acceptanceFile: undefined, worker });
  assert.equal(result.status, "verified");
  assert.equal(result.handoff.strategy, "peer");
  const receipt = JSON.parse(fs.readFileSync(result.handoff.receipt));
  assert.equal(receipt.checks.base.release.pass, true);
  assert.equal(receipt.checks.base.acceptance.pass, false);
  assert.equal(receipt.checks.peer.acceptance.pass, true);
});

test("pair runs all four slots, keeps acceptance private, and selects the independently passing peer", { timeout: 15000 }, async t => {
  const fx = fixture(t);
  let started = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  const worker = { model: "test", slots: 4, generate: async request => {
    assert.doesNotMatch(JSON.stringify(request.messages), /private (release|acceptance) sentinel/);
    if (++started === 4) {
      fs.writeFileSync(fx.acceptanceFile, "changed while running");
      fs.writeFileSync(path.join(fx.root, "integration.test"), "changed while running");
      release();
    }
    await gate;
    if (request.responseSchema?.name === "project_sources") return stop(Object.fromEntries(fx.ids.map(id => [id, code(1)])));
    return stop({source:code(0)});
  } };
  const j = await runSwarmPair({ ...fx, worker });
  assert.equal(j.status, "verified");
  assert.equal(j.team.slots, 3);
  assert.equal(j.team.generatedCalls, 3);
  assert.equal(j.solo.generatedCalls, 1);
  assert.equal(j.handoff.strategy, "peer");
  assert.deepEqual(j.handoff.adopted, fx.ids);
  assert.equal(fs.readFileSync(path.join(j.candidate, "alpha.mjs"), "utf8"), code(1));
  const checks = JSON.parse(fs.readFileSync(j.handoff.receipt)).checks;
  assert.equal(checks.base.release.pass, true);
  assert.equal(checks.base.release.detail, "private release sentinel");
  assert.equal(checks.base.acceptance.pass, false);
  assert.equal(checks.peer.acceptance.pass, true);
  await assert.rejects(runSwarmPair({ ...fx, worker }), /EEXIST/);
  assert.equal(started, 4);
});

test("held pair compares both projects and reworks only the named owner without disclosing private checks", async t => {
  enableReuseGuidance(t);
  const fx = fixture(t);
  const plan = JSON.parse(fs.readFileSync(fx.file));
  plan.modules[2].dependsOn = ["alpha", "beta"];
  fs.writeFileSync(fx.file, JSON.stringify(plan));
  const worker = { model: "test", slots: 2, generate: async request => {
    const prompt = JSON.stringify(request.messages);
    assert.doesNotMatch(prompt, /private (release|acceptance) sentinel/);
    if (request.responseSchema?.name !== "peer_review") assert.doesNotMatch(prompt, /style alone/);
    if (request.responseSchema?.name === "project_sources") return stop(Object.fromEntries(fx.ids.map(id => [id, code(2)])));
    if (request.responseSchema?.name === "peer_review") {
      assert.ok(prompt.includes(code(0)) && prompt.includes(code(2)));
      assert.match(request.messages[0].content, /callers.*public contract/);
      assert.match(request.messages[0].content, /arguments, units, returns and errors/);
      assert.match(request.messages[0].content, /first wrong result/);
      assert.deepEqual(request.responseSchema.schema.properties.entry.enum, ["gamma"]);
      return stop({ entry: "gamma", owner: "alpha", test: "assert unit value", expected: "alpha is one. " + "文".repeat(1600), correction: "Use the unit value for alpha" });
    }
    const corrected = ownerOf(request) === "alpha" && prompt.includes("Use the unit value");
    return stop({ source: code(corrected ? 1 : 0) });
  } };
  const j = await runSwarmPair({ ...fx, worker });
  assert.equal(j.team.slots, 1);
  assert.equal(j.initialHandoff.strategy, null);
  assert.equal(j.review.owner, "alpha");
  assert.equal(j.review.entry, "gamma");
  assert.match(j.review.review, /assert unit value/);
  assert.ok(Buffer.byteLength(j.review.review) < 16384);
  assert.equal(j.review.repairedTeam.pass, true);
  assert.equal(j.repair.generatedCalls, 1);
  assert.equal(j.handoff.strategy, "base");
  assert.equal(j.status, "verified");
});

test("truncated projects never become candidate files and a valid team remains usable", async t => {
  const fx = fixture(t), limits = [];
  const worker = { model: "test", slots: 4, generate: async request => {
    if (request.responseSchema?.name !== "project_sources") return stop({source:code(1)});
    limits.push(request.maxTokens);
    return { finish: "length", content: JSON.stringify(Object.fromEntries(fx.ids.map(id => [id, code(1)]))) };
  } };
  const j = await runSwarmPair({ ...fx, worker, maxTokens: 100 });
  assert.deepEqual(limits, [100, 200, 400]);
  assert.equal(j.solo.status, "held");
  assert.equal(j.solo.files, undefined);
  assert.equal(j.status, "verified");
  assert.equal(j.handoff.preferred, "team");
});

test("pair falls back to solo when team owners fail and preserves a hold on an incomplete review", async t => {
  const fx = fixture(t);
  let answer = "invalid team source";
  const worker = {model: "test", slots: 4, generate: async request => {
    if (request.responseSchema?.name === "project_sources") return stop(Object.fromEntries(fx.ids.map(id => [id, code(answer === code(0) ? 0 : 1)])));
    if (request.responseSchema?.name === "peer_review") return {finish:"length", content:'{"owner":"alpha","review":"incomplete"}'};
    return stop({source:answer});
  }};
  const solo = await runSwarmPair({ ...fx, worker });
  assert.equal(solo.team.files, null);
  assert.equal(solo.handoff.preferred, "solo");
  assert.equal(solo.status, "verified");
  answer = code(0);
  const held = await runSwarmPair({ ...fx, worker, jobId:"held" });
  assert.equal(held.status, "held");
  assert.equal(held.candidate, null);
  assert.equal(held.review.issue, "no reproducible peer assertion");
  assert.equal(held.repair, undefined);
});

test("pair rejects unsupported slot counts and missing CLI option values before creating a job", async t => {
  const fx = fixture(t);
  await assert.rejects(runSwarmPair({ ...fx, worker:{slots:1} }), /two server slots/);
  let output = "";
  const stream = { write: text => { output += text; } };
  assert.equal(await runFactoryCommand(["factory","swarm","pair",fx.file,"--acceptance-test"],{cwd:fx.root, stdout:stream,stderr:stream}),2);
  assert.match(output,/--acceptance-test requires a value/);
  assert.equal(fs.existsSync(path.join(fx.root,"pairs")),false);
});

test("offline reconciliation can replay the same private acceptance test on saved files", async t => {
  const fx = fixture(t);
  for (const [dir, value] of [["base", 0], ["peer", 1]]) {
    fs.mkdirSync(path.join(fx.root, dir));
    for (const id of fx.ids) fs.writeFileSync(path.join(fx.root, dir, id + ".mjs"), code(value));
  }
  const invoke = (output, ...extra) => runFactoryCommand([
    "factory", "swarm", "reconcile", "plan.json", "base", "peer", "--output", output, ...extra,
  ], { cwd: fx.root, verifier: fx.verifier, stdout: { write() {} }, stderr: { write() {} } });
  const read = dir => JSON.parse(fs.readFileSync(path.join(fx.root, dir, "result.json")));
  assert.equal(await invoke("ordinary"), 0);
  assert.equal(read("ordinary").strategy, "base");
  assert.equal(read("ordinary").acceptanceSha256, undefined);

  usePlanAcceptance(fx);
  assert.equal(await invoke("by-plan"), 0);
  assert.equal(read("by-plan").strategy, "peer");
  fs.writeFileSync(path.join(fx.root, "override.test"), "operator override");
  assert.equal(await invoke("override", "--acceptance-test", "override.test"), 0);
  assert.equal(read("override").strategy, "base");
  assert.equal(read("override").acceptanceSha256, createHash("sha256").update("operator override").digest("hex"));

  assert.equal(await invoke("gated", "--acceptance-test", "independent.test"), 0);
  const gated = read("gated");
  assert.equal(gated.strategy, "peer");
  assert.equal(gated.checks.base.acceptance.pass, false);
  assert.equal(gated.checks.peer.acceptance.pass, true);
  assert.equal(gated.acceptanceSha256, createHash("sha256").update(fs.readFileSync(fx.acceptanceFile)).digest("hex"));

  fs.writeFileSync(path.join(fx.root, "peer", "alpha.mjs"), code(0));
  assert.equal(await invoke("held-by-plan"), 1);
  assert.equal(read("held-by-plan").candidate, null);
  assert.equal(await invoke("held", "--acceptance-test", "independent.test"), 1);
  assert.equal(read("held").candidate, null);
  fs.writeFileSync(fx.acceptanceFile, "  \n");
  assert.equal(await invoke("empty", "--acceptance-test", "independent.test"), 2);
  assert.equal(fs.existsSync(path.join(fx.root, "empty")), false);
});

test("an interrupted pair waits for its arms, records interruption and publishes no handoff", async t => {
  const fx = fixture(t), stopRun = new AbortController();
  const worker = {model:"test", slots:4, generate: async request => {
    stopRun.abort(new Error("operator stopped pair"));
    request.signal.throwIfAborted();
  }};
  await assert.rejects(runSwarmPair({ ...fx, worker, signal:stopRun.signal }), /operator stopped pair/);
  const dir = path.join(fx.root, "pairs", fx.jobId);
  const state = JSON.parse(fs.readFileSync(path.join(dir, "result.json")));
  assert.equal(state.status, "interrupted");
  assert.equal(state.candidate, null);
  assert.equal(fs.existsSync(path.join(dir, "handoff")), false);
});
