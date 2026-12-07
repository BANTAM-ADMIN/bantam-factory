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
async function until(predicate) {
  const deadline = Date.now() + 5000;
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
