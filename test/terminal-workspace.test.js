import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough, Writable } from "node:stream";
import { setImmediate as painted } from "node:timers/promises";
import { stripVTControlCharacters as strip } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inputParser } from "../src/terminal/input.js";
import { projectFiles } from "../src/terminal/files.js";
import { openWorkspace, useWorkspace } from "../src/terminal/workspace.js";
import { editor, layout, renderWorkspace } from "../src/terminal/view.js";
import { width, frameDelta, short } from "../src/terminal/canvas.js";
import { liveAnswer } from "../src/live-answer.js";

function sandbox(t) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-tty-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  fs.writeFileSync(path.join(workspace, "Read me.md"), "# Notes\nHello");
  return workspace;
}
function setup(t) {
  const workspace = sandbox(t);
  let raw = "",
    live = { idle: true, model: "Local" },
    next = null;
  const input = new PassThrough();
  input.setRawMode = (value) => {
    input.isRaw = value;
  };
  const output = new Writable({
    write(b, _, done) {
      raw += b.toString();
      done();
    },
  });
  Object.assign(output, { columns: 92, rows: 32 });
  const ui = openWorkspace({ workspace, input, output, color: true });
  t.after(() => ui.close());
  ui.bind(
    () => live,
    (request) => {
      next = request;
      return true;
    },
  );
  async function type(s) {
    await painted();
    raw = "";
    input.write(s);
    await painted();
    return strip(raw);
  }
  return { workspace, input, output, ui, live, type, raw: () => raw, request: () => next };
}

test("web workers, pipes and classic mode keep the line-oriented CLI", () => {
  const tty = { isTTY: true, setRawMode() {} };
  assert.ok(useWorkspace(tty, tty, { NO_COLOR: "1" }));
  for (const flags of [
    { BANTAM_WEB_DRAFTS: "1" },
    { BANTAM_WEB_DRAFTS: "0" },
    { BANTAM_TERMINAL: "plain" },
    { TERM: "dumb" },
    { BANTAM_ASCII_BANNER: "1" },
  ])
    assert.equal(useWorkspace(tty, tty, flags), false);
  assert.equal(useWorkspace(tty, {}, {}), false);
  assert.equal(useWorkspace({}, tty, {}), false);
});

test("mouse, bracketed paste and UTF-8 can be split at any byte", () => {
  const log = [],
    p = inputParser({
      keys: (x) => log.push(x),
      paste: (x) => log.push(["paste", x]),
      mouse: (...m) => log.push(m),
    });
  for (const b of Buffer.from("☀\x1b[<0;8;4M\x1b[<0;8;4m\x1b[200~A\r\n🚀\x1b[2J\n/quit\x1b[201~"))
    p.feed(Buffer.from([b]));
  p.close();
  assert.deepEqual(log, ["☀", [0, 7, 3, false], [0, 7, 3, true], ["paste", "A\n🚀\n/quit"]]);
});

test("files are bounded, plain text, local and never follow symlinks", (t) => {
  const ws = sandbox(t);
  const files = projectFiles(ws);
  for (const f of [".env", "server.key", "id_rsa"]) fs.writeFileSync(path.join(ws, f), "secret");
  fs.mkdirSync(path.join(ws, "sub"));
  fs.writeFileSync(path.join(ws, "sub", "demo.txt"), "ok\x1b[2J\r\n\u202e.");
  fs.writeFileSync(path.join(ws, "bytes"), Buffer.from([0, 1]));
  fs.writeFileSync(path.join(ws, "invalid"), Buffer.from([255, 254]));
  fs.writeFileSync(path.join(ws, "big"), "q".repeat(98303) + "世界");
  if (process.platform !== "win32") {
    fs.symlinkSync("sub", path.join(ws, "link"));
    fs.symlinkSync("Read me.md", path.join(ws, "view"));
  }
  assert.deepEqual(
    files.list().map((f) => f.name),
    ["sub", "big", "bytes", "invalid", "Read me.md"],
  );
  assert.equal(files.preview("sub/demo.txt").text, "ok\n.");
  assert.equal(files.preview("big").clipped, true);
  assert.equal(files.preview("big").text.length, 98303);
  for (const file of [
    "bytes",
    "invalid",
    "link/demo.txt",
    "view",
    "sub/../Read me.md",
    "../key",
    "/tmp/key",
    "server.key",
    ".env",
    "id_rsa",
  ])
    assert.ok(files.preview(file).error, file);
});

test("edits and clicks use terminal cells, and unchanged frames write nothing", () => {
  assert.equal(width(short("界界𐐀", 4)), 3);
  assert.deepEqual(editor("a界a\n📚", 6, 3), { lines: ["a界", "a", "📚"], at: { x: 2, y: 2 } });
  assert.equal(layout(71, 24, true, 0.39).left, 0);
  assert.equal(layout(72, 24, true, 0.85).left, 36);
  const state = {
    panel: true,
    ratio: 0.39,
    tab: "files",
    log: [],
    color: true,
    folder: "Studio",
    recent: [],
    files: [],
    dir: "",
    line: "Question",
    cursor: 8,
    attach: "Read me.md",
    scroll: 0,
    first: 0,
    index: 0,
    model: "Qwen",
    changes: new Set(),
  };
  for (const [cols, rows] of [
    [30, 14],
    [71, 24],
    [72, 19],
    [83, 42],
    [120, 30],
    [160, 44],
  ]) {
    const frame = renderWorkspace({ ...state }, cols, rows);
    const { lines, write } = frameDelta(frame);
    for (const line of lines) assert.equal(width(strip(line)), cols);
    assert.ok(write);
    assert.equal(frameDelta(frame, lines).write, "");
    if (frame.left) {
      const remove = frame.hits.find((h) => h.op === "remove");
      assert.equal(frame.at(remove.x + remove.w - 2, remove.y).op, "remove");
      assert.ok(frame.cursor.x < frame.left && frame.cursor.y < rows);
    }
  }
});

test("selecting a file preserves a draft and does not send it", async (t) => {
  const { ui, type, raw, input } = setup(t);
  const requests = [];
  ui.rl.on("line", (line) => requests.push(ui.submitted(line)));
  await painted();
  assert.ok(input.isRaw);
  assert.match(strip(raw()), /What are we working on/);
  await type("Can you check this?");
  assert.match(await type("\t\r"), /Ask about this file/);
  assert.match(await type("\r"), /In your message/);
  assert.equal(ui.rl.line, "Can you check this?");
  assert.deepEqual(requests, []);
  await type("\r");
  assert.deepEqual(requests, ["Can you check this?\nFile: Read me.md"]);
  await type("And this?\r");
  assert.equal(requests[1], "And this?");
  ui.close();
  assert.equal(input.isRaw, false);
  assert.ok(raw().endsWith("\x1b[?1049l"));
  assert.equal(input.listenerCount("data"), 0);
});

test("a paste waits for Enter, a new folder cannot discard a draft, and approvals own the next line", async (t) => {
  const { ui, live, type, request, workspace } = setup(t);
  fs.mkdirSync(path.join(workspace, "Next"));
  const lines = [];
  ui.rl.on("line", (line) => lines.push(ui.submitted(line)));
  await type("\x1b[200~first\n/quit\x1b[201~");
  assert.deepEqual(lines, []);
  await type("\x0e");
  assert.equal(request(), null);
  await type("\r");
  assert.deepEqual(lines, ["first\n/quit"]);
  live.ask = "Approval needed";
  await type("\x0f\x0e\x1b[200~yes\x1b[201~");
  assert.equal(request(), null);
  assert.equal(ui.rl.line, "");
  await type("\r");
  assert.equal(lines.at(-1), "");
  live.ask = "";
  await type("\x0f");
  await type("\x1b[B");
  await type("\r");
  await type("\x13");
  assert.deepEqual(request(), { workspace: path.join(fs.realpathSync(workspace), "Next") });
});

test("a hidden input stays out of both the transcript and readline history", async (t) => {
  const { ui, type, raw } = setup(t);
  const secret = ui.secret("API key (hidden)");
  await type("private-demo-key");
  assert.doesNotMatch(raw(), /private-demo-key/);
  await type("\r");
  assert.equal(await secret, "private-demo-key");
  assert.equal(ui.rl.line, "");
  assert.deepEqual(ui.rl.history, []);
});

test("streamed prose is painted in place without writing a second readline prompt", async (t) => {
  const { ui, type, raw, live, output } = setup(t);
  live.working = "writing";
  await type("next idea");
  const renderer = liveAnswer({ rl: ui.rl, output, web: false, onDraft: ui.draft, now: () => 500 });
  renderer.action('{"a":"respond","text":"First words');
  await painted();
  assert.match(strip(raw()), /First words/);
  assert.doesNotMatch(strip(raw()), /"respond"/);
  assert.equal(renderer.firstDraftAt, 500);
  renderer.clear();
  ui.reply("Complete answer");
  ui.finished({ turns: [{ editApplied: true, parsedAction: { a: "replace", p: "Read me.md" } }] });
  await painted();
  assert.match(strip(raw()), /1 file changed/);
  assert.equal(ui.rl.line, "next idea");
  output.columns = 42;
  output.emit("resize");
  await painted();
  assert.equal(ui.rl.line, "next idea");
});
