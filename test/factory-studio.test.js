import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import http from "node:http";
import path from "node:path";
import {
  openStudio,
  runStudio,
  studioConfig,
} from "../src/factory/studio/coordinator.js";
import { createStudioToolset } from "../src/mcp/toolsets/studio.js";
import { StudioControls } from "../docker/studio/controls.mjs";
import { captureStudioViewport } from "../docker/studio/capture.mjs";
import { withStudioCodexImageSlot } from "../src/factory/studio/media.js";
import {
  editStudioHistory,
  fitStudioHistory,
  rollingStudioHistory,
} from "../src/factory/studio/history.js";
import { startMcpServer } from "../src/mcp/server.js";
import { createBantamServer } from "../src/server.js";
import { runFactoryCommand } from "../src/factory-cli.js";
import { once } from "node:events";

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test("the Studio CLI routes its history flag and validates the selected mode", async (t) => {
  let error = "";
  const code = await runFactoryCommand(
    [
      "factory",
      "swarm",
      "studio",
      "test",
      "--history-mode",
      "invalid",
      "--factory-home",
      temp(t),
    ],
    {
      stderr: {
        write(message) {
          error += message;
        },
      },
    },
  );
  assert.equal(code, 2);
  assert.match(error, /Choose rolling or editable/);
});
test("coordinator sees the remaining turns and actual model usage", async (t) => {
  const meters = [];
  const worker = {
    model: "fixture",
    contextTokens: 65536,
    async generate({ messages, responseSchema }) {
      assert.equal(responseSchema.schema.type, "object");
      assert.ok(responseSchema.schema.anyOf.length > 1);
      meters.push(JSON.parse(messages[1].content).meter);
      const choice =
        meters.length === 1
          ? { tool: "studio_files", args: {}, observation: "list project" }
          : {
              tool: "finish",
              args: { status: "blocked", summary: "empty site" },
              observation: "empty",
            };
      return {
        finish: "stop",
        content: JSON.stringify(choice),
        usage: { prompt_tokens: 111, completion_tokens: 12 },
      };
    },
  };
  const result = await runStudio({
    task: "Inspect the site",
    root: temp(t),
    worker,
    maxTurns: 2,
  });
  assert.deepEqual(
    meters.map((x) => x.turnsRemainingIncludingCurrent),
    [2, 1],
  );
  assert.equal(meters[1].slotWindowTokens, 65536);
  assert.equal(meters[1].lastCoordinatorInputTokens, 111);
  assert.deepEqual(result.swarmUsage, {
    calls: 2,
    meteredCalls: 2,
    inputTokens: 222,
    outputTokens: 24,
  });
});

test("a coordinator that finishes too early receives the exact physical input actions it can take", async t => {
  let turns = 0;
  const worker = {
    async generate({ messages }) {
      const context = JSON.parse(messages[1].content);
      const browser = context.tools.find(tool => tool.name === "studio_browser");
      assert.ok(browser.arguments.action.enum.includes("controls"));
      assert.ok(browser.arguments.ref);
      if (turns++) {
        const { error } = JSON.parse(context.history.at(-1).observed);
        assert.match(error, /click, key, text or scroll/);
      }
      const status = turns === 1 ? "reviewed" : "blocked";
      return { finish: "stop", content: JSON.stringify({
        tool: "finish", observation: "No physical input yet.", args: { status, summary: "No input." },
      }) };
    },
  };
  const result = await runStudio({ root: temp(t), task: "Inspect the page", worker, maxTurns: 2 });
  assert.equal(result.steps, 2);
  assert.equal(result.status, "blocked");
});

test("an opt-in transcript edit changes only the model view and leaves the original goal and journal intact", async (t) => {
  const root = temp(t),
    seen = [];
  const choices = [
    { tool: "studio_files", args: {}, observation: "discard this exploration" },
    { tool: "studio_files", args: {}, observation: "retain this evidence" },
    {
      tool: "studio_context",
      args: { keepTurns: [2], notes: "use the retained observation" },
      observation: "compact",
    },
    {
      tool: "finish",
      args: { status: "blocked", summary: "fixture" },
      observation: "end",
    },
  ];
  const worker = {
    contextTokens: 65536,
    countTokens: async (s) => s.length,
    async generate({ messages }) {
      seen.push(JSON.parse(messages[1].content));
      return {
        finish: "stop",
        content: JSON.stringify(choices[seen.length - 1]),
      };
    },
  };
  await runStudio({
    root,
    worker,
    task: "Immutable goal",
    jobId: "edit",
    maxTurns: 4,
    contextMode: "editable",
  });
  assert.equal(seen[3].goal, "Immutable goal");
  assert.equal(seen[3].workingNotes, "use the retained observation");
  assert.deepEqual(
    seen[3].history.map((x) => x.turn),
    [2, 3],
  );
  assert.match(
    fs.readFileSync(path.join(root, "studio/edit/events.jsonl"), "utf8"),
    /discard this exploration/,
  );
  assert.throws(
    () => editStudioHistory([{ turn: 2 }], { keepTurns: [1], notes: "" }),
    /visible/,
  );
  assert.throws(
    () => editStudioHistory([{ turn: 2 }], { keepTurns: [2, 2], notes: "" }),
    /unique/,
  );
});

test("history projections retain complete turns and reserve space for the fixed prompt", async () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({
    turn: i + 1,
    source: "abc",
  }));
  assert.deepEqual(rollingStudioHistory(rows), rows.slice(-18));
  const render = (xs) => "prefix" + xs.map((x) => x.source).join("");
  const fit = await fitStudioHistory(rows, {
    render,
    countTokens: async (s) => s.length,
    budget: 15,
  });
  assert.deepEqual(fit, rows.slice(-3));
  await assert.rejects(
    fitStudioHistory(rows, {
      render,
      countTokens: async (s) => s.length,
      budget: 5,
    }),
    /fixed prompt/,
  );
});
test("three Codex image lanes are shared with queued work and released after failure", async (t) => {
  const old = process.env.BANTAM_CONFIG_DIR;
  process.env.BANTAM_CONFIG_DIR = temp(t);
  t.after(() => {
    if (old === undefined) delete process.env.BANTAM_CONFIG_DIR;
    else process.env.BANTAM_CONFIG_DIR = old;
  });
  let active = 0,
    peak = 0;
  const results = await Promise.allSettled(
    Array.from({ length: 7 }, (_, i) =>
      withStudioCodexImageSlot(async () => {
        active++;
        peak = Math.max(peak, active);
        try {
          await new Promise((resolve) => setTimeout(resolve, 25));
          if (i === 1) throw Error("image provider failed");
          return i;
        } finally {
          active--;
        }
      }),
    ),
  );
  assert.equal(peak, 3);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 6);
  assert.match(results[1].reason.message, /provider failed/);
  assert.deepEqual(
    fs.readdirSync(path.join(process.env.BANTAM_CONFIG_DIR, "runtime")),
    [],
  );
});

test("settings persist for terminal, web and live studio requests; off blocks media", async (t) => {
  const dir = temp(t);
  const old = process.env.BANTAM_CONFIG_DIR;
  process.env.BANTAM_CONFIG_DIR = dir;
  t.after(() => {
    if (old === undefined) delete process.env.BANTAM_CONFIG_DIR;
    else process.env.BANTAM_CONFIG_DIR = old;
  });
  const cfg = studioConfig({});
  const server = createBantamServer({
    token: "studio-test",
    getStatus: () => ({}),
    runTask: () => {},
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const url =
    "http://127.0.0.1:" + server.address().port + "/api/settings/image-worker";
  assert.equal((await fetch(url)).status, 401);
  const headers = {
    "x-bantam-token": "studio-test",
    "content-type": "application/json",
  };
  const modelingUrl = url.replace("image-worker", "modeling-worker");
  assert.equal((await fetch(modelingUrl)).status, 401);
  for (const worker of ["sculta-blender", "sculta", "off"]) {
    const result = await fetch(modelingUrl, { method: "POST", headers, body: JSON.stringify({ worker }) });
    assert.deepEqual(await result.json(), { worker });
    assert.deepEqual(await (await fetch(modelingUrl, { headers })).json(), { worker });
    assert.equal(cfg.modelingWorker, worker);
  }
  for (const worker of ["local", "codex", "off"]) {
    const reply = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ worker }),
    });
    assert.deepEqual(await reply.json(), { worker });
    assert.deepEqual(await (await fetch(url, { headers })).json(), { worker });
    assert.equal(cfg.imageWorker, worker);
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(dir, "settings.json"))).imageMode,
      worker === "codex",
    );
  }
  assert.equal(
    (await fetch(url, { method: "POST", headers, body: '{"worker":"nope"}' }))
      .status,
    400,
  );
  assert.equal(
    studioConfig({ BANTAM_IMAGE_GENERATION_PROVIDER: "comfyui" }).imageWorker,
    "local",
  );
  const exampleConfig = path.resolve("examples/comfyui/krea2.json");
  const postSettings = async (payload) => fetch(url, { method: "POST", headers, body: JSON.stringify(payload) });
  assert.deepEqual(await (await postSettings({worker:"local", comfyConfig:exampleConfig})).json(), {worker:"local", comfyConfig:exampleConfig});
  assert.equal(cfg.comfyConfig, exampleConfig);
  assert.equal((await postSettings({worker:"codex", comfyConfig:path.join(dir,"missing.json")})).status, 400);
  assert.equal(cfg.imageWorker, "local");
  assert.equal(cfg.comfyConfig, exampleConfig);
  assert.deepEqual(await (await postSettings({worker:"off", comfyConfig:""})).json(), {worker:"off"});
  assert.equal(cfg.comfyConfig, null);
  const studio = await openStudio({ root: dir, config: cfg, worker: {} });
  await assert.rejects(
    studio.perform("studio_media", {
      items: [{ kind: "image", prompt: "a test" }],
    }),
    /turned off/,
  );
});

test("Studio submits an operator workflow and binds uploaded edits on a running server", async (t) => {
  const dir = temp(t);
  const calls = [], submitted = [];
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=", "base64");
  const mock = http.createServer(async (req, res) => {
    calls.push(req.url.split("?")[0]);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.url.startsWith("/view?")) {
      res.setHeader("content-type", "image/png");
      return res.end(png);
    }
    if (req.url === "/upload/image") {
      assert.match(req.headers["content-type"], /multipart/);
      assert.ok(Buffer.concat(chunks).includes(png));
      return res.end(JSON.stringify({ type: "input", name: "ref.png", subfolder: "uploads" }));
    }
    if (req.url === "/prompt") {
      submitted.push(JSON.parse(Buffer.concat(chunks)));
      return res.end(JSON.stringify({ prompt_id: submitted.at(-1).prompt_id }));
    }
    const id = req.url.slice("/history/".length);
    res.end(JSON.stringify({ [id]: { status: { completed: true }, outputs: { "3": { images: [{filename:"result.png"}] } } } }));
  });
  mock.listen(0, "127.0.0.1");
  await once(mock, "listening");
  t.after(() => mock.close());
  const graph = {
    "1": { class_type: "CustomTextEncoder", inputs: { text: "saved" } },
    "2": { class_type: "LoadImage", inputs: { image: "default.png" } },
    "3": { class_type: "SaveImage", inputs: {} },
  };
  const file = path.join(dir, "workflow-config.json");
  const config = { url: "http://127.0.0.1:" + mock.address().port, workflow: "graph.json", bindings: { prompt: ["1","text"] }, outputs: ["3"] };
  fs.writeFileSync(path.join(dir, "graph.json"), JSON.stringify(graph));
  fs.writeFileSync(file, JSON.stringify(config));
  const studio = await openStudio({ root: dir, config: studioConfig({}, { worker: "local", comfyConfig: file }), worker: {} });
  const media = async (item) => (await studio.perform("studio_media", {items:[{ kind: "image", prompt: "operator graph", ...item }]})).assets[0];
  const rendered = await media({});
  assert.equal(rendered.backend, "comfyui");
  assert.deepEqual(fs.readFileSync(path.join(studio.site, rendered.path)), png);
  assert.equal(submitted[0].prompt["1"].inputs.text, "operator graph");
  assert.equal(submitted[0].prompt["2"].inputs.image, "default.png");
  assert.match((await media({source: rendered.path})).error, /bindings.image/);
  assert.match((await media({size: "128x128"})).error, /width binding/);
  assert.deepEqual(calls, ["/prompt", "/history/" + submitted[0].prompt_id, "/view"]);
  config.bindings.image = ["2", "image"];
  fs.writeFileSync(file, JSON.stringify(config));
  assert.ok((await media({source: rendered.path})).path);
  assert.equal(submitted[1].prompt["2"].inputs.image, "uploads/ref.png");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,"graph.json"))), graph);
});

test("parallel file owners receive shared context and failed generations preserve the candidate", async (t) => {
  const dir = temp(t),
    seed = fs.mkdtempSync(path.join(dir, "public-"));
  fs.writeFileSync(path.join(seed, "index.html"), "<b>old</b>");
  fs.mkdirSync(path.join(seed, "assets"));
  fs.writeFileSync(path.join(seed, "assets/hero.png"), "asset");
  fs.writeFileSync(path.join(seed, ".env"), "private");
  fs.symlinkSync(path.join(seed, ".env"), path.join(seed, "alias.json"));
  let active = 0,
    peak = 0,
    fail = false;
  const worker = {
    async generate({ messages }) {
      const text = messages[1].content;
      assert.ok(text.includes("assets/hero.png"));
      if (
        text.startsWith("Implement the complete contents of index.html") &&
        !fail
      )
        assert.match(text, /Planned file app\.js is being built in this batch/);
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 10));
      active--;
      const js = text.startsWith("Implement the complete contents of app.js");
      const source = js
        ? fail
          ? "app.js"
          : 'document.title = "Ready";'
        : "<b>ready</b>";
      return { finish: "stop", content: JSON.stringify({ source }) };
    },
  };
  const s = await openStudio({ root: dir, workspace: seed, worker });
  assert.deepEqual((await s.perform("studio_files", { path: "./" })).files, [
    "assets/hero.png",
    "index.html",
  ]);
  const assignments = ["index.html", "app.js"].map((p) => ({
    path: p,
    task: "Implement",
    context: [
      "assets/hero.png",
      p === "index.html" ? "./app.js" : "index.html",
    ],
  }));
  await s.perform("studio_build", { assignments });
  assert.equal(peak, 2);
  assert.equal(
    fs.readFileSync(path.join(seed, "index.html"), "utf8"),
    "<b>old</b>",
  );
  fs.writeFileSync(path.join(s.site, "index.html"), "<b>accepted</b>");
  fail = true;
  await assert.rejects(
    s.perform("studio_build", { assignments }),
    /placeholder/,
  );
  assert.equal(
    fs.readFileSync(path.join(s.site, "index.html"), "utf8"),
    "<b>accepted</b>",
  );
  await assert.rejects(
    s.perform("studio_build", {
      assignments: [{ path: "../x.js", task: "x" }],
    }),
    /relative/,
  );
});

test("a coordinator can retrieve an exact source passage beyond its first page", async (t) => {
  const studio = await openStudio({ root: temp(t), worker: {} });
  const source = "// header\n".repeat(900) + "function restart() {}\n";
  fs.writeFileSync(path.join(studio.site, "game.js"), source);
  const first = await studio.perform("studio_files", { path: "game.js" });
  const second = await studio.perform("studio_files", {
    path: "game.js",
    offset: first.nextOffset,
  });
  assert.equal(first.totalChars, source.length);
  assert.equal(second.nextOffset, null);
  assert.equal(first.source + second.source, source);
  assert.equal(
    (
      await studio.perform("studio_files", {
        path: "game.js",
        offset: 9000,
        limit: 8,
      })
    ).source,
    "function",
  );
});

test("capture retries bring the same page forward and report a missing screenshot independently", async () => {
  const methods = [];
  let recover = true;
  const send = async (method, params) => {
    methods.push(method);
    if (method === "Page.bringToFront") return {};
    if (recover && params.fromSurface === false) return { data: "pixels" };
    throw Error("Internal error");
  };
  assert.deepEqual(await captureStudioViewport(send, "page"), { data: "pixels" });
  assert.deepEqual(methods, ["Page.captureScreenshot", "Page.bringToFront", "Page.captureScreenshot", "Page.captureScreenshot"]);
  recover = false;
  const result = await captureStudioViewport(send, "page");
  assert.match(result.frameError, /Page.captureScreenshot.*Internal error/);
  assert.equal(result.data, undefined);
});

test("a pending Studio probe retains its expression and cannot count a blocked click as a playtest", async t => {
  const session = await openStudio({ root: temp(t), worker: { model: "test" } });
  const frame = { data: "eA==", mimeType: "image/jpeg", width: 960, height: 640, errors: [] };
  const replies = [
    { probeStatus: "pending", nextAction: "Use resume" },
    { probeStatus: "ready", actionApplied: false },
    { probeStatus: "complete", probe: "42", probeExpression: "original()" },
    { probeStatus: "pending" },
    { probeStatus: "error", probeError: "fixture exception" },
  ];
  session.browser.frame = async () => ({ ...frame, ...replies.shift() });
  const perform = args => session.perform("studio_browser", args);
  await perform({ action: "probe", expression: "original()" });
  assert.equal(session.pendingProbe, true);
  assert.equal((await perform({ action: "click", x: 1, y: 1 })).actionApplied, false);
  assert.equal(session.interactions, 0);
  assert.deepEqual(session.probes, []);
  await perform({ action: "resume", probeWaitMs: 500 });
  assert.deepEqual(session.probes, [{ expression: "original()", result: "42" }]);
  assert.equal(session.pendingProbe, false);
  await perform({ action: "probe", expression: "rejected()" });
  await assert.rejects(perform({ action: "resume" }), /fixture exception/);
  assert.equal(session.pendingProbe, false);
  assert.equal(session.probes.length, 1);
  await assert.rejects(perform({ action: "resume", expression: "other()" }), /original expression/);
  replies.push({ data: undefined, actionApplied: true, frameError: "Page.captureScreenshot: Internal error",
    nextAction: "Use look" });
  const click = await perform({ action: "click", x: 1, y: 1, probeWaitMs: 300 });
  assert.equal(click.image, undefined);
  assert.equal(click.frame, undefined);
  assert.equal(click.actionApplied, true);
  assert.equal(session.interactions, 1);
  assert.equal(session.frameMissing, true);
  replies.push({});
  assert.ok((await perform({ action: "look" })).image.data);
  assert.equal(session.frameMissing, false);
});

test("a real browser resumes the original async probe and reload discards outstanding work",
  { skip: process.env.BANTAM_TEST_STUDIO_BROWSER !== "1" }, async t => {
    const session = await openStudio({ root: temp(t), worker: { model: "test" } });
    t.after(() => session.close());
    fs.writeFileSync(path.join(session.site, "index.html"), "<button onclick='window.clicks++'>Issue</button><script>window.clicks=0</script>");
    const perform = args => session.perform("studio_browser", args);
    await perform({ action: "open" });
    const expression = "new Promise(resolve => { document.querySelector('button').click(); setTimeout(() => resolve(window.clicks), 1600) })";
    const first = await perform({ action: "probe", expression, probeWaitMs: 100 });
    assert.equal(first.probeStatus, "pending");
    assert.ok(first.image.data && fs.existsSync(path.join(session.dir, first.frame)));
    const second = await perform({ action: "probe", expression, probeWaitMs: 100 });
    assert.equal(second.actionApplied, false);
    assert.equal((await perform({ action: "resume" })).probe, "1");
    assert.equal(session.probes.at(-1).expression, expression);
    await assert.rejects(perform({ action: "resume" }), /No browser probe/);
    await perform({ action: "probe", expression: "new Promise(() => {})", probeWaitMs: 100 });
    await perform({ action: "reload" });
    assert.equal((await perform({ action: "probe", expression: "window.clicks" })).probe, "0");
  });

test("Studio can physically click a current accessible control and rejects changed or covered targets",
  { skip: process.env.BANTAM_TEST_STUDIO_BROWSER !== "1" }, async t => {
    const session = await openStudio({ root: temp(t), worker: { model: "test" } });
    t.after(() => session.close());
    fs.writeFileSync(path.join(session.site, "index.html"), `
      <button hidden>Hidden</button><button disabled>Unavailable</button>
      <label><input type="checkbox" checked> Music</label>
      <div style="height:1800px"></div>
      <button id="save" onclick="window.trustedClicks += Number(event.isTrusted)">Save</button>
      <script>window.trustedClicks = 0</script>`);
    const perform = args => session.perform("studio_browser", args);
    const probe = expression => perform({ action: "probe", expression });
    const snapshot = () => perform({ action: "controls" });
    const saveRef = result => result.controls.items.find(item => item.name === "Save").ref;
    const first = await perform({ action: "open", width: 420, height: 460, includeControls: true });
    assert.ok(first.image.data);
    assert.equal(first.controls.total, 3);
    assert.deepEqual(first.controls.items.find(item => item.name === "Unavailable"),
      { name: "Unavailable", role: "button", disabled: true });
    assert.equal(first.controls.items.find(item => item.name === "Music").checked, "true");
    await snapshot();
    const stale = await perform({ action: "click", ref: saveRef(first) });
    assert.match(stale.controlError, /stale control/);
    assert.equal(stale.actionApplied, false);
    assert.ok(stale.image.data);
    const ref = saveRef(stale);
    await assert.rejects(perform({ action: "click", ref, x: 0, y: 0 }), /ref or click coordinates/);
    await perform({ action: "click", ref });
    assert.equal((await probe("({clicks:window.trustedClicks,scrolled:window.scrollY>0})")).probe,
      '{"clicks":1,"scrolled":true}');
    await probe("document.getElementById('save').textContent = 'Discard'");
    assert.match((await perform({ action: "click", ref })).controlError, /changed/);
    await probe("document.getElementById('save').textContent = 'Save'");
    await probe("document.body.insertAdjacentHTML('beforeend','<div style=\"position:fixed;inset:0;background:white\"></div>')");
    const blocked = await perform({ action: "click", ref: saveRef(await snapshot()) });
    assert.match(blocked.controlError, /covered/);
    assert.equal(blocked.actionApplied, false);
    assert.ok(blocked.image.data && blocked.controls.items.length);
    assert.equal(session.interactions, 1);
    await probe("document.body.innerHTML = '<label>First<input></label><label>Second<input></label><button>Store</button>'");
    let form = await snapshot();
    const field = name => form.controls.items.find(item => item.name === name).ref;
    await perform({ action: "click", ref: field("First") });
    form = await perform({ action: "text", ref: field("Store"), text: "wrong" });
    assert.match(form.controlError, /cannot accept text/);
    await assert.rejects(perform({ action: "key", ref: field("Second"), key: "Tab" }), /ref is valid for click or text/);
    await perform({ action: "text", ref: field("Second"), text: "correct" });
    assert.equal((await probe("Array.from(document.querySelectorAll('input'), x => x.value)")).probe, '["","correct"]');
    await probe("document.body.innerHTML = Array.from({length:51}, (_,i) => '<button>Choice '+i+'</button>').join('')");
    const page = await snapshot();
    assert.equal(page.controls.items.length, 48);
    assert.equal(page.controls.total, 51);
    const next = await perform({ action: "controls", controlsOffset: page.controls.nextOffset });
    assert.deepEqual(next.controls.items.map(item => item.name), ["Choice 48", "Choice 49", "Choice 50"]);
    assert.equal(next.controls.nextOffset, null);
    await perform({ action: "reload" });
    assert.match((await perform({ action: "click", ref: next.controls.items[0].ref })).controlError, /stale control/);
  });

test("long control context is paged without losing a reference or cutting off the cursor", async () => {
  const group = { nodeId: "group", role: { value: "group" }, name: { value: "A".repeat(170) } };
  const buttons = Array.from({ length: 51 }, (_, i) => ({
    nodeId: String(i), backendDOMNodeId: i + 1, parentId: group.nodeId,
    role: { value: "button" }, name: { value: String(i).padStart(160, "b") },
  }));
  const controls = new StudioControls(async () => ({ nodes: [group, ...buttons] }));
  const names = [];
  let offset = 0;
  do {
    const page = await controls.snapshot(offset);
    assert.equal(page.total, 51);
    assert.ok(page.items.length > 0 && page.items.length < 48);
    assert.ok(JSON.stringify(page).length < 6000);
    for (const item of page.items) {
      assert.ok(item.ref);
      assert.deepEqual(item.context, ["A".repeat(120)]);
      names.push(item.name);
    }
    offset = page.nextOffset;
  } while (offset !== null);
  assert.deepEqual(names, buttons.map(button => button.name.value));
});

test("Studio resolves repeated controls in their current row or named group",
  { skip: process.env.BANTAM_TEST_STUDIO_BROWSER !== "1" }, async t => {
    const session = await openStudio({ root: temp(t), worker: { model: "test" } });
    t.after(() => session.close());
    fs.writeFileSync(path.join(session.site, "index.html"), `
      <table aria-label="Schedule"><tbody>
        <tr><th scope="row">Room A</th><th scope="row">Late</th><td><button>Book</button></td></tr>
        <tr><td>Room B</td><td><button>Book</button></td></tr>
      </tbody></table>
      <form aria-label="Delivery"><fieldset><legend>West</legend><label>Name<input></label></fieldset></form>
      <script>window.count=0;document.addEventListener('click', e => { if(e.isTrusted) window.count++ })</script>`);
    const perform = args => session.perform("studio_browser", args);
    const probe = expression => perform({ action: "probe", expression });
    const page = await perform({ action: "open", includeControls: true });
    const [first, second] = page.controls.items.filter(x => x.name === "Book");
    assert.deepEqual(first.context, ["Schedule", "Room A / Late"]);
    assert.deepEqual(second.context, ["Schedule", "Room B"]);
    const field = page.controls.items.find(x => x.role === "textbox");
    assert.deepEqual(field.context, ["Delivery", "West"]);

    await probe("document.querySelector('tbody').prepend(document.querySelector('tbody').lastElementChild)");
    await perform({ action: "click", ref: second.ref });
    assert.equal((await probe("window.count")).probe, "1");
    await probe("document.querySelector('tbody td').textContent = 'Room C'");
    const blocked = await perform({ action: "click", ref: second.ref });
    assert.equal(blocked.actionApplied, false);
    assert.match(blocked.controlError, /context changed/);
    assert.ok(blocked.controls.items.some(x => x.context.includes("Room C")));
    assert.equal((await probe("window.count")).probe, "1");

    const ref = blocked.controls.items.find(x => x.role === "textbox").ref;
    await probe("document.querySelector('legend').textContent='East'");
    assert.equal((await perform({ action: "text", ref, text: "misdirected" })).actionApplied, false);
    assert.equal((await probe("document.querySelector('input').value")).probe, '""');
  });

test("Studio Chromium renders distinct color emoji for visual playtests",
  { skip: process.env.BANTAM_TEST_STUDIO_BROWSER !== "1" }, async t => {
    const session = await openStudio({ root: temp(t), worker: { model: "test" } });
    t.after(() => session.close());
    fs.writeFileSync(path.join(session.site, "index.html"), "<title>Glyph test</title>");
    await session.perform("studio_browser", { action: "open" });
    const { probe } = await session.perform("studio_browser", { action: "probe", expression: `(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const ctx = canvas.getContext('2d');
      ctx.font = '42px sans-serif';
      const glyphs = new Set();
      let colored = 0;
      for (const symbol of ['🦊', '🦉', '🦋']) {
        ctx.clearRect(0, 0, 64, 64);
        ctx.fillText(symbol, 2, 48);
        glyphs.add(canvas.toDataURL());
        const pixels = ctx.getImageData(0, 0, 64, 64).data;
        if (pixels.some((r, i) => i % 4 === 0 && pixels[i + 3] > 128 &&
          Math.max(r, pixels[i + 1], pixels[i + 2]) - Math.min(r, pixels[i + 1], pixels[i + 2]) > 30)) colored++;
      }
      return {distinct: glyphs.size, colored};
    })()` });
    assert.deepEqual(JSON.parse(probe), { distinct: 3, colored: 3 });
  });

test(
  "MCP returns native pixels from persistent offline browsers with separate caller state",
  { skip: process.env.BANTAM_TEST_STUDIO_BROWSER !== "1" },
  async (t) => {
    const dir = temp(t);
    const seed = fs.mkdtempSync(path.join(dir, "public-"));
    fs.writeFileSync(
      path.join(seed, "index.html"),
      '<body style="background:white"><button style="width:200px;height:100px" onclick="document.body.style.background=\'red\'">Change color</button>',
    );
    const server = await startMcpServer({
      roomDir: dir,
      port: 0,
      toolsets: ["studio"],
      factories: {
        studio: () =>
          createStudioToolset({
            workspace: seed,
            worker: {},
            config: { imageWorker: "off" },
          }),
      },
    });
    t.after(() => server.close());
    async function call(caller, args, expectedProbe) {
      const res = await fetch(server.url + "/mcp/" + caller, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer " + server.token,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "studio_browser", arguments: args },
        }),
      });
      const { result } = await res.json();
      assert.ok(!result.isError, result.content[0].text);
      assert.equal(result.content[1].type, "image");
      assert.equal(result.content[1].mimeType, "image/jpeg");
      assert.ok(!Object.hasOwn(result.structuredContent, "data"));
      if (expectedProbe !== undefined)
        assert.equal(result.structuredContent.probe, expectedProbe);
      return result.content[1].data;
    }
    const a = await call("owner-a", { action: "open" });
    const changed = await call("owner-a", { action: "click", x: 60, y: 50 });
    assert.notEqual(a, changed);
    await call(
      "owner-a",
      {
        action: "probe",
        expression:
          "({color:document.body.style.background, open:localStorage.length})",
      },
      '{"color":"red","open":0}',
    );
    await call("owner-a", { action: "probe", expression: "const value = 6; Promise.resolve(value * 7)" }, "42");
    await call("owner-a", { action: "probe", expression: "fetch('./index.html').then(r => r.status)" }, "200");
    assert.equal(await call("owner-a", { action: "look" }), changed);
    assert.equal(await call("owner-b", { action: "open" }), a);
    for (let i = 0; i < 4; i++) {
      const frames = await Promise.all(
        ["owner-a", "owner-b"].map((caller) =>
          call(caller, { action: "look", waitMs: 0 }),
        ),
      );
      assert.deepEqual(frames, [changed, a]);
    }
  },
);
