import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { runFactoryCommand } from "../src/factory-cli.js";
import { localSwarmStatus, localSwarmWorker } from "../src/factory/swarm-cell.js";

const factory = fileURLToPath(new URL("../bin/bantamfactory", import.meta.url));
const invoke = promisify(execFile);
function temp(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-cli-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  return cwd;
}

async function worker(t) {
  const calls = [];
  const data = {
    "/health": { status: "ok" },
    "/props": { total_slots: 2, modalities: { vision: false } },
    "/v1/models": { data: [{ id: "Qwen4-35B-A3B" }] },
    "/slots": [
      { n_ctx: 8192, is_processing: false },
      { n_ctx: 16384, is_processing: true, prompt: "never-show-prompt" },
    ],
  };
  const server = createServer((req, res) => {
    calls.push([req.method, req.url]);
    if (!Object.hasOwn(data, req.url)) res.statusCode = 404;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(data[req.url] ?? {}));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return { data, calls, endpoint: "http://127.0.0.1:" + server.address().port };
}

test("the installed wrapper exposes focused swarm help and retains the long form", async t => {
  const cwd = temp(t);
  const [bare, help, long] = await Promise.all([
    invoke(factory, ["swarm"], { cwd }),
    invoke(factory, ["swarm", "--help"], { cwd }),
    invoke(factory, ["factory", "swarm", "--help"], { cwd }),
  ]);
  assert.equal(bare.stdout, help.stdout);
  assert.equal(long.stdout, help.stdout);
  for (const cmd of ["start", "status", "run", "plan", "pair", "reconcile", "studio", "watch", "workflow"])
    assert.ok(bare.stdout.includes("bantamfactory swarm " + cmd));
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test("status uses read-only loopback metadata and leaves the job store untouched", async t => {
  const cwd = temp(t);
  const { calls, endpoint } = await worker(t);
  const { stdout, stderr } = await invoke(factory, ["swarm", "status", "--endpoint", endpoint, "--json"], { cwd });
  assert.equal(stderr, "");
  assert.deepEqual(JSON.parse(stdout), {
    endpoint, state: "ready", model: "Qwen4-35B-A3B", slots: 2, busy: 1,
    minTokens: 8192, maxTokens: 16384, totalTokens: 24576, vision: false, nativeTools: true,
  });
  const long = await invoke(factory, ["factory", "swarm", "--status", "--endpoint", endpoint], { cwd });
  assert.match(long.stdout, /2 slots.*1 busy.*8192.*16384/);
  assert.doesNotMatch(long.stdout, /never-show-prompt/);
  assert.ok(calls.every(([method]) => method === "GET"));
  assert.deepEqual(fs.readdirSync(cwd), []);
  await assert.rejects(localSwarmStatus("http://example.invalid:8080"), /loopback/);
});

test("live sampling reads only slot counts and hides stale or incomplete occupancy", async t => {
  const { calls, endpoint, data } = await worker(t);
  const client = await localSwarmWorker(endpoint);
  calls.length = 0;
  assert.equal(await client.busySlots(), 1);
  data["/slots"][0].is_processing = true;
  assert.equal(await client.busySlots(), 2);
  delete data["/slots"][1].is_processing;
  assert.equal(await client.busySlots(), null);
  data["/slots"].pop();
  assert.equal(await client.busySlots(), null);
  assert.equal(calls.length, 4);
  assert.ok(calls.every(([method, route]) => method === "GET" && route === "/slots"));
});

test("parked workers are left alone, inconsistent metadata is never displayed as capacity", async t => {
  const { calls, endpoint, data } = await worker(t);
  data["/health"] = { state: "parked", model: "idle" };
  assert.deepEqual(await localSwarmStatus(endpoint), { endpoint, state: "parked", model: "idle" });
  assert.deepEqual(calls, [["GET", "/health"]]);
  delete data["/health"];
  data["/props"].is_sleeping = true;
  assert.equal((await localSwarmStatus(endpoint)).state, "sleeping");
  assert.equal(calls.some(([, url]) => url === "/slots"), false);
  data["/props"] = { total_slots: 8 };
  await assert.rejects(localSwarmStatus(endpoint), /inconsistent/);
  delete data["/props"];
  delete data["/slots"][1].n_ctx;
  delete data["/slots"][0].is_processing;
  const info = await localSwarmStatus(endpoint);
  assert.equal(info.totalTokens, null);
  assert.equal(info.busy, null);
});

test("swarm aliases preserve input validation and never reinterpret an unknown command as a task", async t => {
  const cwd = temp(t);
  const { calls, endpoint } = await worker(t);
  const stdout = { write() { assert.fail("unexpected stdout"); } };
  for (const [args, expected] of [
    [["status", "--slots", "8"], /expected status/],
    [["status", "--endpoint"], /requires a loopback/],
    [["--task", "task", "--slots", "0", "--endpoint", endpoint], /invalid --slots/],
    [["--brief-file", "unknown.txt"], /unknown.txt/],
    [["start", "a", "b"], /one project brief/],
    [["strat"], /expected a command/],
    [["workflow"], /job id/],
    [["watch"], /job id/],
  ]) {
    let error = "";
    const stderr = { write(text) { error += text; } };
    assert.equal(await runFactoryCommand(["factory", "swarm", ...args], { cwd, stdout, stderr }), 2);
    assert.match(error, expected);
  }
  assert.deepEqual(calls, []);
});

test("chat routes :swarm to the selected local worker without sending chat prompts", { timeout: 20000 }, async t => {
  const cwd = temp(t);
  const { calls, endpoint } = await worker(t);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("BANTAM_")));
  const chat = invoke(factory, ["chat", "--workspace", cwd, "--endpoint", endpoint, "--profile", "qwen4-native",
    "--no-ground", "--no-pregate", "--no-rooster"], {
    cwd, timeout: 15000, env: { ...env, HOME: cwd, BANTAM_HOME: cwd, BANTAM_GPU_HANDOFF: "off",
      BANTAM_CHAT_RUNS: "0", BANTAM_SKIP_GRAMMAR_CHECK: "1", BANTAM_STREAM: "0", NO_COLOR: "1" },
  });
  // readline treats lines arriving in one paste window as a single request.
  // Synchronize on each response as an interactive caller would.
  const lines = [
    [/type a request/i, ":swarm status"],
    [/2 slots.*1 busy/, ':swarm start "two words" --slots 0'],
    [/invalid --slots/, ":swarm"],
    [/bantamfactory swarm watch/, "exit"],
  ];
  let received = "";
  const feed = chunk => {
    received += chunk;
    if (lines.length && lines[0][0].test(received)) {
      received = "";
      chat.child.stdin.write(lines.shift()[1] + "\n");
    }
  };
  chat.child.stdout.on("data", feed);
  chat.child.stderr.on("data", feed);
  const { stdout, stderr } = await chat;
  assert.match(stdout, /2 slots.*1 busy/);
  assert.match(stderr, /invalid --slots/);
  assert.match(stdout, /bantamfactory swarm watch/);
  assert.doesNotMatch(stdout + stderr, /never-show-prompt/);
  assert.equal(calls.some(([method, url]) => method === "POST" && url.includes("completions")), false);
});
