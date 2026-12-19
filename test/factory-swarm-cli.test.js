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
import { connectChatSwarm } from "../src/factory/chat-swarm.js";
import { qwen4ToolConversation } from "../src/qwen4-tools.js";
import { fakeSlots } from "./fixtures/fake-slot-sharing.js";

const factory = fileURLToPath(new URL("../bin/bantamfactory", import.meta.url));
const invoke = promisify(execFile);
function temp(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-cli-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  return cwd;
}

async function worker(t, complete) {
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
  const server = createServer(async (req, res) => {
    calls.push([req.method, req.url]);
    res.setHeader("content-type", "application/json");
    if (complete && req.url === "/completion") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const reply = await complete(JSON.parse(body));
      res.end(JSON.stringify({ content: reply.content, stopped_eos: true, tokens_evaluated: 120, tokens_predicted: 30 }));
      return;
    }
    if (complete && req.url === "/v1/chat/completions") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const message = { role: "assistant", ...await complete(JSON.parse(body)) };
      res.end(JSON.stringify({ choices: [{ message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }],
        usage: { prompt_tokens: 400, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 90 } } }));
      return;
    }
    if (!Object.hasOwn(data, req.url)) res.statusCode = 404;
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
  for (const cmd of ["demo", "start", "status", "run", "plan", "pair", "reconcile", "studio", "watch", "workflow"])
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

test("chat rejects a single slot or incompatible worker and leaves sleeping workers alone", async t => {
  const { data, calls, endpoint } = await worker(t);
  const model = { endpoint, profile: { nativeTools: true } };
  data["/v1/models"].data[0].id = "other";
  await assert.rejects(connectChatSwarm(model), /Qwen4/);
  data["/v1/models"].data[0].id = "Qwen4-35B-A3B";
  data["/props"].total_slots = 1;
  data["/slots"].pop();
  await assert.rejects(connectChatSwarm(model), /at least two slots/);
  calls.length = 0;
  data["/health"] = { state: "sleeping" };
  await assert.rejects(connectChatSwarm(model), /sleeping/);
  assert.deepEqual(calls, [["GET", "/health"]]);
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
    [["demo", "extra"], /demo: use --help/],
    [["demo", "--checks-dir", "other"], /demo: use --help/],
    [["demo", "--slots", "0"], /invalid --slots/],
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

function runChat(cwd, endpoint, lines, shareDirectory) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("BANTAM_")));
  if (shareDirectory) env.BANTAM_SWARM_SHARE_DIR = shareDirectory;
  const chat = invoke(factory, ["chat", "--workspace", cwd, "--endpoint", endpoint, "--profile", "qwen4-native",
    "--no-ground", "--no-pregate", "--no-rooster", "--max-turns", "6"], {
    cwd, timeout: 15000, env: { ...env, HOME: cwd, BANTAM_HOME: cwd, BANTAM_GPU_HANDOFF: "off",
      BANTAM_CHAT_RUNS: "0", BANTAM_SKIP_GRAMMAR_CHECK: "1", BANTAM_STREAM: "0", NO_COLOR: "1" },
  });
  // readline treats lines arriving in one paste window as a single request.
  // Synchronize on each response as an interactive caller would.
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
  return chat;
}

test("a chat lead can read a long shared specification before accepting both drafts", { timeout: 20000 }, async t => {
  const cwd = temp(t), directory = temp(t);
  const spec = "Preserve zero.\n" + "Return null for missing observations.\n".repeat(125);
  fs.writeFileSync(path.join(cwd, "common.md"), spec);
  const lead = [], files = ["low.mjs", "high.mjs"];
  const call = (name, args) => ({ tool_calls: [{ id: "call" + lead.length, type: "function",
    function: { name, arguments: JSON.stringify(args) } }] });
  const source = p => "export const " + path.parse(p).name + " = row => row?." + path.parse(p).name + " ?? null;\n";
  const server = await fakeSlots(directory, body => {
    if (body.grammar) {
      const { messages } = qwen4ToolConversation(body.prompt, ["write_file"]);
      const item = JSON.parse(messages.find(m => m.role === "user").content);
      assert.match(item.reference, /Preserve zero/);
      return { content: JSON.stringify({ a: "write_file", p: item.assignedPath, content: source(item.assignedPath) }) };
    }
    lead.push(body);
    if (lead.length === 1) return call("parallel_files", {
      mode: "draft", reference: "common.md", files: files.map(path => ({ path })),
    });
    if (lead.length === 2) return call("read_file", { path: "common.md" });
    if (lead.length === 3) return call("apply_drafts", { ids: "1,2" });
    return body.tools.some(t => t.function.name === "done")
      ? call("done", { summary: "Reader edit complete." }) : call("respond", { text: "Reader edit complete." });
  });
  t.after(() => server.close());
  const { stdout } = await runChat(cwd, server.endpoint, [
    [/type a request/i, ":swarm"],
    [/Swarm on/, "Use parallel workers to create low.mjs and high.mjs from common.md."],
    [/Reader edit complete/i, ":swarm status"],
    [/Last round/, "exit"],
  ], directory);
  assert.deepEqual(server.errors, []);
  assert.equal(lead.length, 4);
  assert.ok(lead[1].tools.some(t => t.function.name === "read_file"));
  assert.match(JSON.stringify(lead[1].messages), /referencePath/);
  assert.doesNotMatch(JSON.stringify(lead[1].messages), /Preserve zero/);
  assert.match(JSON.stringify(lead[2].messages), /Preserve zero/);
  assert.match(JSON.stringify(lead[3].messages), /wrote batch of 2/);
  assert.match(stdout, /2\/2 confirmed/);
  assert.doesNotMatch(server.seeds.join(""), /"assignedPath":|"source":/);
  for (const p of files) assert.equal(fs.readFileSync(path.join(cwd, p), "utf8"), source(p));
  assert.deepEqual(fs.readdirSync(directory), []);
});

test("chat routes :swarm to the selected local worker without sending chat prompts", { timeout: 20000 }, async t => {
  const cwd = temp(t);
  const { calls, endpoint } = await worker(t);
  const { stdout, stderr } = await runChat(cwd, endpoint, [
    [/type a request/i, ":swarm status"],
    [/2 slots.*1 busy/, ':swarm start "two words" --slots 0'],
    [/invalid --slots/, ":swarm"],
    [/Swarm on/, ":swarm off"],
    [/Swarm off/, "exit"],
  ]);
  assert.match(stdout, /2 slots.*1 busy/);
  assert.match(stderr, /invalid --slots/);
  assert.match(stdout, /Swarm on.*2 local slots/);
  assert.match(stdout, /Swarm off/);
  assert.doesNotMatch(stdout, /bantamfactory swarm watch/);
  assert.doesNotMatch(stdout + stderr, /never-show-prompt/);
  assert.equal(calls.some(([method, url]) => method === "POST" && url.includes("completions")), false);
});

test("a native chat lead releases its slot, receives both reports and keeps one conversation after :swarm off",
  { timeout: 20000 }, async t => {
    const cwd = temp(t);
    const lead = [], workers = [], ordinary = [];
    const call = (name, args) => ({ tool_calls: [{ id: "tool", type: "function",
      function: { name, arguments: JSON.stringify(args) } }] });
    // Only answer when both worker requests have reached the server. A lead
    // holding an entire-run lease would deadlock on this two-slot server.
    let release;
    const overlap = new Promise(resolve => { release = resolve; });
    const names = req => req.tools.map(tool => tool.function.name);
    const { endpoint } = await worker(t, async req => {
      if (names(req).includes("delegate")) {
        lead.push(req);
        if (lead.length === 1) return call("delegate", { tasks: [
          { label: "Lint", task: "Review lint settings" },
          { label: "Tests", task: "Review test settings" },
        ] });
        return { content: lead.length === 2 ? "One combined build answer." : "Quick follow-up." };
      }
      if (!names(req).includes("shell")) {
        const id = workers.push(req);
        if (id === 2) release();
        await overlap;
        return { content: "private-report-" + id };
      }
      ordinary.push(req);
      return call("respond", { text: "Normal chat resumed." });
    });
    const { stdout, stderr } = await runChat(cwd, endpoint, [
      [/type a request/i, ":swarm 2"],
      [/Swarm on/, "Review the build settings for lint and tests."],
      [/\+2 worker calls/, "Which setting matters?"],
      [/Quick follow-up/, ":swarm status"],
      [/2 slots.*1 busy/, ":swarm off"],
      [/Swarm off/, "What did we discuss?"],
      [/Normal chat resumed/, "exit"],
    ]);
    assert.equal(workers.length, 2);
    assert.deepEqual(workers.map(w => w.id_slot).sort(), [0, 1]);
    for (const req of workers)
      assert.ok(names(req).every(n => ["list_dir", "read_file", "search", "inspect", "respond", "query"].includes(n)));
    assert.equal(lead.length, 3);
    assert.ok(names(lead[0]).includes("write_batch"));
    assert.equal(ordinary.length, 1);
    for (const req of lead) assert.ok(!names(req).includes("done"));
    for (const id of [1, 2]) assert.ok(JSON.stringify(lead[1].messages).includes("private-report-" + id));
    assert.match(JSON.stringify(lead[2].messages), /One combined build answer/);
    assert.match(JSON.stringify(ordinary[0].messages), /Quick follow-up/);
    assert.ok(!names(ordinary[0]).includes("delegate"));
    assert.equal(stdout.match(/One combined build answer/g)?.length, 1);
    assert.match(stdout, /2\/2 reports.*Lead reviewing/);
    assert.match(stdout, /Last round.*2\/2 reports/);
    assert.doesNotMatch(stdout + stderr, /private-report|never-show-prompt|invalid action/i);
  });

test("a chat lead selects exact parallel proposals and makes one checked edit", { timeout: 20000 }, async t => {
  const cwd = temp(t);
  fs.writeFileSync(path.join(cwd, "left.mjs"), "export const count = 1;\n");
  const lead = [], workers = [];
  const call = (name, args) => ({ tool_calls: [{ id: "call", type: "function",
    function: { name, arguments: JSON.stringify(args) } }] });
  const { endpoint } = await worker(t, async req => {
    if (req.grammar && !req.tools) {
      workers.push(req);
      return { content: JSON.stringify({ a: "write_file", p: "right.mjs", content: "export const count = 3;\n" }) };
    }
    const tools = req.tools.map(tool => tool.function.name);
    if (tools.includes("apply_drafts")) {
      lead.push(req);
      if (lead.length === 1) return call("parallel_files", {
        mode: "draft", files: [{ path: "left.mjs" }, { path: "right.mjs" }],
      });
      if (lead.length === 2) return call("apply_drafts", { ids: "1,2" });
      return call(tools.includes("done") ? "done" : "respond",
        tools.includes("done") ? { summary: "Applied two proposals." } : { text: "Applied two proposals." });
    }
    workers.push(req);
    return call("replace", { path: "left.mjs", old: "count = 1", new: "count = 2" });
  });
  const { stdout, stderr } = await runChat(cwd, endpoint, [
    [/type a request/i, ":swarm"],
    [/Swarm on/, "Change left.mjs to export count 2 and create right.mjs exporting count 3."],
    [/Applied two proposals/, "exit"],
  ]);
  assert.equal(workers.length, 2);
  assert.equal(lead.length, 3, stdout.slice(-800));
  assert.ok(lead[0].tools.some(t => t.function.name === "write_batch"));
  assert.deepEqual(lead[1].tools.map(t => t.function.name), ["apply_drafts"]);
  assert.ok(lead.every(body => body.reasoning_effort === "none"));
  assert.match(JSON.stringify(lead[1].messages), /count = 2/);
  assert.match(JSON.stringify(lead[1].messages), /count = 3/);
  assert.match(JSON.stringify(lead[2].messages), /wrote batch of 2/);
  const calls = lead[2].messages.flatMap(m => m.tool_calls ?? []).map(c => c.function.name);
  assert.ok(calls.includes("apply_drafts"));
  assert.ok(!calls.includes("write_batch"));
  assert.equal(fs.readFileSync(path.join(cwd, "left.mjs"), "utf8"), "export const count = 2;\n");
  assert.equal(fs.readFileSync(path.join(cwd, "right.mjs"), "utf8"), "export const count = 3;\n");
  assert.doesNotMatch(stdout + stderr, /invalid action|stale edit/i);
});
