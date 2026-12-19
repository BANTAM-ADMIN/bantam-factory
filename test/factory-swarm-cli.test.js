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
      const request = JSON.parse(body);
      const reply = await complete(request);
      const usage = { stop: true, stopped_eos: true, tokens_evaluated: 120, tokens_predicted: 30 };
      if (request.stream) {
        res.setHeader("content-type", "text/event-stream");
        res.write("data: " + JSON.stringify({ content: reply.content }) + "\n\n");
        res.end("data: " + JSON.stringify(usage) + "\n\n");
      } else res.end(JSON.stringify({ ...usage, content: reply.content }));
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

function runChat(cwd, endpoint, lines) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("BANTAM_")));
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
      if (req.grammar.includes("replace"))
        return { content: JSON.stringify({ a: "replace", p: "left.mjs", old: "count = 1", new: "count = 2" }) };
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
    throw Error("unexpected tool request");
  });
  const { stdout, stderr } = await runChat(cwd, endpoint, [
    [/type a request/i, ":swarm"],
    [/Swarm on/, "Change left.mjs to export count 2 and create right.mjs exporting count 3."],
    [/Applied two proposals/, "exit"],
  ]);
  assert.equal(workers.length, 2);
  assert.ok(workers.every(r => r.stream && r.grammar));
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

test("file routing leaves review read-only and restores the full menu after dispatch", { timeout: 20000 }, async t => {
  const cwd = temp(t);
  const files = ["a.js", "b.js", "c.js", "d.js"];
  fs.mkdirSync(path.join(cwd, "checks"));
  for (const f of files) {
    fs.writeFileSync(path.join(cwd, f), "export const n = 2;\n");
    fs.writeFileSync(path.join(cwd, "checks", f.replace(".js", ".test.js")), "// private example " + f);
  }
  const lead = [], workers = [];
  const { endpoint } = await worker(t, async req => {
    if (req.grammar) {
      workers.push(req);
      return { content: JSON.stringify({ a: "respond", text: "No issue found." }) };
    }
    lead.push(req);
    if (lead.length === 1) return { tool_calls: [{ id: "review", type: "function", function: {
      name: "parallel_files", arguments: JSON.stringify({ mode: "review", reference: "checks/", files: files.map(path => ({ path })) }),
    } }] };
    return { content: "Four reviews returned." };
  });
  const { stdout } = await runChat(cwd, endpoint, [
    [/type a request/i, ":swarm"],
    [/Swarm on/, "Review each of a.js, b.js, c.js and d.js. Trust flags alone. Are they consistent?"],
    [/Four reviews returned/, "exit"],
  ]);
  assert.equal(workers.length, 4);
  assert.ok(workers.every(r => r.stream && r.grammar.includes("respond") && !r.grammar.includes("replace")));
  for (const f of files) {
    const matches = workers.filter(r => r.prompt.includes("// private example " + f));
    assert.equal(matches.length, 1);
    assert.ok(matches[0].prompt.includes('"assignedPath":"' + f + '"'));
    assert.equal(matches[0].prompt.split("// private example ").length, 2);
  }
  assert.doesNotMatch(stdout, /private example/);
  const tools = i => lead[i].tools.map(t => t.function.name);
  assert.equal(tools(0)[0], "parallel_files");
  assert.ok(!tools(0).includes("shell") && tools(0).includes("read_file"));
  const readHelp = i => lead[i].tools.find(t => t.function.name === "read_file").function.description;
  assert.match(readHelp(0), /shared contract/);
  assert.doesNotMatch(readHelp(1), /shared contract/);
  assert.ok(tools(1).includes("inspect"));
  assert.ok(tools(1).includes("delegate"));
  assert.ok(!tools(1).includes("apply_drafts"));
  const schema = lead[0].tools.find(t => t.function.name === "parallel_files").function.parameters;
  assert.deepEqual(schema.properties.mode.enum, ["review"]);
  assert.match(stdout, /2 workers.*4 assignments/);
  for (const f of files) assert.equal(fs.readFileSync(path.join(cwd, f), "utf8"), "export const n = 2;\n");
});

test("chat shows the recorded check before a conflicting answer and carries it into the next request",
  { timeout: 22000 }, async t => {
    const cwd = temp(t);
    fs.writeFileSync(path.join(cwd, "gate.test.mjs"), "import assert from 'node:assert/strict'; assert.equal(2+2,4);\n");
    const prompts = [];
    const { endpoint } = await worker(t, async req => {
      prompts.push(JSON.stringify(req.messages));
      const call = (name, args) => ({ tool_calls: [{ id: "step" + prompts.length, type: "function",
        function: { name, arguments: JSON.stringify(args) } }] });
      if (prompts.length === 1) return call("shell", { command: "node --test gate.test.mjs" });
      if (prompts.length === 2) return call("shell", { command: "node -e \"require('node:assert/strict').equal(5,0)\"" });
      if (prompts.length === 3) return req.tools.some(t => t.function.name === "done")
        ? call("done", { summary: "Both checks succeeded." }) : call("respond", { text: "Both checks succeeded." });
      return call("respond", { text: "Follow-up received." });
    });
    // Only fixed, local Node commands in this fixture's temporary workspace.
    const { stdout } = await runChat(cwd, endpoint, [
      [/type a request/i, ":sandbox off"],
      [/sandbox: OFF/i, ":swarm"],
      [/Swarm on/, "Run the tests and a separate inline assertion, then summarize."],
      [/Both checks succeeded/, "Which checks passed?"],
      [/Follow-up received/, "exit"],
    ]);
    assert.equal(prompts.length, 4);
    assert.match(stdout, /done with caveats A check passed on turn 1.*turn 2 exited with code 1/);
    assert.match(stdout, /The agent reported “Both checks succeeded\.”/);
    assert.doesNotMatch(stdout, /done with caveats Both checks succeeded/);
    const context = prompts[3];
    assert.match(context, /turn 2 exited with code 1.*\(done with caveats\)/);
    assert.ok(context.indexOf("turn 2 exited with code 1") < context.indexOf("Both checks succeeded."));
  });
