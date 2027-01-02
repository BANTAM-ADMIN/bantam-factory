import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createWebSession, splitWebCommand } from "../src/web-session.js";

const fixture = fileURLToPath(
  new URL("./fixtures/web-cli.mjs", import.meta.url),
);
const ttyOptions = { skip: process.platform === "win32", timeout: 10000 };
async function until(predicate, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > deadline)
      throw new Error("Timed out waiting for the web terminal");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
function sessionFor(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-web-session-"));
  const session = createWebSession({
    argv: ["serve", "--workspace", dir],
    cli: fixture,
  });
  let output = "";
  session.subscribe((event) => {
    if (event.type === "output") output += event.data;
  });
  t.after(async () => {
    session.close();
    await until(() => !session.snapshot().running);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { session, dir, output: () => output };
}

test("web command arguments preserve quoting without shell interpretation", () => {
  assert.deepEqual(
    splitWebCommand(
      "bantamfactory factory build \"fix the bug\" --verify 'npm test'",
    ),
    ["factory", "build", "fix the bug", "--verify", "npm test"],
  );
  assert.deepEqual(
    splitWebCommand('factory build "$(touch /tmp/do-not-run)"'),
    ["factory", "build", "$(touch /tmp/do-not-run)"],
  );
  assert.throws(() => splitWebCommand('factory build "unfinished'), /quote/);
  assert.throws(() => splitWebCommand("bash -c malicious"), /BANTAM command/);
});

test(
  "the web adapter provides a real interactive CLI terminal and preserves it across subscribers",
  ttyOptions,
  async (t) => {
    const { session, dir, output } = sessionFor(t);
    session.start();
    await until(() => session.snapshot().ready);
    assert.match(output(), /TTY:true/);
    assert.ok(output().includes(`CWD:${dir}`));
    const first = [];
    const unsubscribe = session.subscribe((event) => first.push(event));
    const cursor = first.at(-1).id;
    unsubscribe();
    session.input(":help\r");
    await until(
      () => output().includes("INPUT::help") && session.snapshot().ready,
    );
    const replay = [];
    const off = session.subscribe((event) => replay.push(event), cursor);
    assert.ok(replay.some((event) => event.data?.includes("INPUT::help")));
    assert.ok(replay.every((event) => event.id > cursor));
    off();
    assert.equal(session.snapshot().running, true);
    assert.throws(() => session.start(), /already connected/);
    assert.throws(() => session.setWorkspace(dir), /End the current session/);
    session.input(":model codex-luna\r");
    await until(() => session.snapshot().model?.includes("codex-luna"));
    session.input("\x03");
    await until(() => output().includes("INTERRUPTED"));
    session.close();
    await until(() => !session.snapshot().running);
  },
);

test(
  "the adapter changes workspace, validates input, and supports standalone commands",
  ttyOptions,
  async (t) => {
    const { session, dir, output } = sessionFor(t);
    const nested = path.join(dir, "nested");
    fs.mkdirSync(nested);
    session.setWorkspace(nested);
    assert.equal(session.snapshot().workspace, nested);
    assert.throws(() => session.input("before start"), /Start a session/);
    assert.throws(() => session.start({ maxTurns: 1.5 }), /integer/);
    session.start({ command: "factory list --json" });
    await until(() => !session.snapshot().running);
    assert.match(output(), /bantam.factory-list/);
    assert.ok(output().includes(nested));
    const result = await session.inspectFactory("list");
    assert.equal(result.cwd, nested);
    await assert.rejects(
      session.inspectFactory("show", "../escape"),
      /valid traveler/,
    );
    session.start();
    await until(() => session.snapshot().ready);
    assert.throws(() => session.resize(0, 0), /dimensions/);
    assert.throws(() => session.input("a".repeat(64001)), /64 KB/);
    session.resize(80, 24);
    session.input("exit\r");
    await until(() => !session.snapshot().running);
    assert.equal(session.snapshot().exitCode, 0);
  },
);

test(
  "the adapter distinguishes the native previous-run picker from the ready prompt",
  ttyOptions,
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-web-resume-"));
    const session = createWebSession({
      argv: ["serve", "--workspace", dir, "--plan"],
      cli: fixture,
    });
    t.after(async () => {
      session.close();
      await until(() => !session.snapshot().running);
      fs.rmSync(dir, { recursive: true, force: true });
    });
    session.start();
    await until(() => session.snapshot().prompt === "resume");
    assert.equal(session.snapshot().ready, false);
    session.input("0\r");
    await until(() => session.snapshot().ready);
    assert.equal(session.snapshot().prompt, null);
  },
);

test(
  "web conversation messages replay canonical answers and observe integration confirmations",
  ttyOptions,
  async (t) => {
    const { session } = sessionFor(t);
    session.start();
    await until(() => session.snapshot().ready);
    session.message("ask: explain this project");
    await until(() =>
      session
        .messages()
        .some(
          (message) =>
            message.role === "assistant" && message.status === "responded",
        ),
    );
    assert.equal(session.messages()[0].text, "ask: explain this project");
    assert.equal(session.messages()[1].text, "A clean canonical response.");
    session.input(":commonplace on\r");
    await until(
      () =>
        session.snapshot().ready && session.snapshot().integrations.commonplace,
    );
    session.input(":commonplace off\r");
    await until(
      () =>
        session.snapshot().ready &&
        !session.snapshot().integrations.commonplace,
    );
    session.input(":rea on\r");
    await until(
      () => session.snapshot().ready && session.snapshot().integrations.rea,
    );
    session.input(":rea off\r");
    await until(
      () => session.snapshot().ready && !session.snapshot().integrations.rea,
    );
    const replay = [];
    session.subscribe((event) => {
      if (event.type === "message") replay.push(event.message);
    })();
    assert.ok(
      replay.some((message) => message.text === "A clean canonical response."),
    );
  },
);

test(
  "native approval prompts are surfaced separately from background activity",
  ttyOptions,
  async (t) => {
    const { session } = sessionFor(t);
    session.start();
    await until(() => session.snapshot().ready);
    session.message("ask-approval");
    await until(() => session.snapshot().prompt === "input");
    assert.equal(session.snapshot().ready, false);
    session.input("n\r");
    await until(() => session.snapshot().ready);
    assert.equal(session.snapshot().prompt, null);
  },
);

test(
  "browser chat waits for the real CLI answer after tool output and preserves multiline requests",
  { ...ttyOptions, timeout: 25000 },
  async (t) => {
    const { createServer } = await import("node:http");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-chat-turn-"));
    const dir = path.join(root, "demo");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "notes.txt"), "Reviewed in blue.");
    const requests = [];
    const server = createServer(async (req, res) => {
      let input = "";
      for await (const data of req) input += data;
      res.setHeader("Content-Type", "application/json");
      if (req.url.endsWith("/tokenize")) return res.end('{"tokens":[0]}');
      if (!req.url.endsWith("/chat/completions"))
        return res.end('{"status":"ok","data":[{"id":"fixture"}]}');
      requests.push(JSON.parse(input));
      const action = requests.length === 1
        ? { a: "read_file", p: "notes.txt" }
        : { a: "respond", text: "**Blue.** The notes were reviewed." };
      res.end(JSON.stringify({
        choices: [{
          index: 0, finish_reason: "stop",
          message: { role: "assistant", content: JSON.stringify(action) },
        }],
        usage: { prompt_tokens: 128, completion_tokens: 14 },
      }));
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const endpoint = "http://127.0.0.1:" + server.address().port;
    const session = createWebSession({
      argv: ["web", "--workspace", dir, "--model", "fixture",
        "--api-url", endpoint + "/v1", "--api-dialect", "chat",
        "--no-ground", "--no-pregate", "--no-factory"],
      environment: {
        PATH: process.env.PATH, LANG: "C.UTF-8", HOME: root,
        BANTAM_HOME: path.join(root, ".bantam"),
        BANTAM_GPU_HANDOFF: "off", BANTAM_ENDPOINT: endpoint,
        BANTAM_STREAM: "0", BANTAM_SKIP_GRAMMAR_CHECK: "1",
      },
    });
    t.after(async () => {
      session.close();
      await until(() => !session.snapshot().running);
      server.closeAllConnections();
      server.close();
      fs.rmSync(root, { recursive: true, force: true });
    });
    const completed = [];
    session.subscribe(event => {
      if (event.type === "message" && event.message.role === "assistant"
          && event.message.status !== "working") completed.push(event.message);
    });
    session.start({ maxTurns: 4 });
    await until(() => session.snapshot().ready, 12000);
    assert.equal(session.snapshot().model, "fixture");
    session.message("Read notes.txt.\n\n    What color?");
    await until(() => !!completed.length, 10000);
    assert.equal(completed.length, 1);
    assert.equal(completed[0].text, "**Blue.** The notes were reviewed.");
    assert.equal(completed[0].metrics.calls, 2);
    assert.equal(completed[0].metrics.turns, 2);
    assert.ok(completed[0].metrics.durationMs >= 0);
    assert.equal(requests.length, 2);
    assert.match(JSON.stringify(requests[1].messages), /Reviewed in blue/);
    assert.equal(session.messages().length, 2);
  },
);

test("live answer deltas replay without replacing or saving the working message", ttyOptions, async (t) => {
  const { session, output } = sessionFor(t);
  const frames = [];
  session.subscribe(event => { if (event.type === "answer_delta") frames.push(event); });
  session.start();
  await until(() => session.snapshot().ready);
  session.message("ask: preview");
  await until(() => frames.length >= 2);
  const pending = session.messages().at(-1);
  assert.equal(pending.status, "working");
  assert.equal(pending.text, "");
  assert.equal(session.snapshot().ready, false);
  assert.deepEqual(frames.map(e => [e.messageId, e.offset, e.delta]),
    [[pending.id, 0, "Dr"], [pending.id, 2, "aft Ω"]]);
  assert.doesNotMatch(output(), /aft Ω/);
  const replay = [];
  const off = session.subscribe(e => replay.push(e), frames[0].id);
  off();
  assert.equal(replay.filter(e => e.type === "answer_delta").length, 1);
  session.input("continue\r");
  await until(() => session.messages().at(-1).status === "responded");
  const done = session.messages().at(-1);
  assert.equal(pending.timing, undefined);
  assert.ok(Number.isSafeInteger(done.timing.firstDraftMs));
  assert.ok(done.timing.firstDraftMs >= 0 && done.timing.firstDraftMs <= done.timing.replyMs);
  assert.equal(done.id, pending.id);
  assert.equal(done.text, "A clean canonical response.");
  assert.doesNotMatch(JSON.stringify(session.messages()), /aft Ω/);
});
