import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { createWebChats } from "../src/web-chats.js";
import { WebChatStore, restoredChatContext } from "../src/web-chat-store.js";
const cli = fileURLToPath(new URL("./fixtures/web-cli.mjs", import.meta.url));
const options = { skip: process.platform === "win32", timeout: 15000 };
async function until(fn) {
  const end = Date.now() + 7000;
  while (!fn()) {
    if (Date.now() > end) throw Error("Web chat timed out.");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
function fixture(t) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-web-chats-"));
  const environment = {
    ...process.env,
    COMMONPLACE_CONFIG: path.join(workspace, "connection.json"),
    COMMONPLACE_TOKEN: "fixture-token-that-is-long-enough",
  };
  const make = () =>
    createWebChats({
      argv: ["serve", "--workspace", workspace],
      cli,
      environment,
    });
  const pools = [];
  t.after(async () => {
    for (const pool of pools) pool.close();
    await until(() =>
      pools.every((pool) => pool.listChats().every((chat) => !chat.running)),
    );
    fs.rmSync(workspace, { recursive: true, force: true });
  });
  return {
    workspace,
    make: () => {
      const pool = make();
      pools.push(pool);
      return pool;
    },
  };
}
async function ask(session, text) {
  const before = session.messages().length;
  session.message(text);
  await until(
    () =>
      session.snapshot().ready &&
      session.messages().length > before &&
      session.messages().at(-1).status !== "working",
  );
  return session.messages().at(-1).text;
}

test(
  "each conversation gets one stable entry and an isolated live CLI context",
  options,
  async (t) => {
    const { make } = fixture(t);
    const pool = make();
    const first = pool.snapshot().chatId,
      a = pool.forChat(first);
    const events = [];
    const off = a.subscribe((event) => events.push(event));
    a.start();
    await until(() => a.snapshot().ready);
    await ask(a, "ask: remember alpha");
    await ask(a, "ask: follow-up in alpha");
    assert.equal(pool.listChats().length, 1);
    assert.equal(pool.listChats()[0].title, "ask: remember alpha");
    const second = pool.createChat().chat.id,
      b = pool.forChat(second);
    assert.notEqual(first, second);
    b.start();
    await until(() => b.snapshot().ready);
    await ask(b, "ask: remember beta");
    assert.equal(await ask(a, "ask: recall"), "Remembered: alpha");
    assert.equal(await ask(b, "ask: recall"), "Remembered: beta");
    assert.equal(pool.listChats().length, 2);
    const loaded = pool.readChat(first);
    assert.equal(
      loaded.messages.filter((message) => message.role === "user").length,
      3,
    );
    assert.equal(loaded.messages.at(-1).text, "Remembered: alpha");
    assert.ok(
      !loaded.messages.some((message) => message.text.includes("beta")),
    );
    off();
    const states = events.filter((event) => event.type === "state");
    assert.ok(states.length > 0);
    for (const event of states) {
      assert.equal(event.chatId, first);
      assert.equal(event.session.chatId, first);
      assert.equal(event.session.chat.id, first);
    }
    // Another tab's blank draft must not replace New chat from this tab.
    const draft = pool.createChat(second).chat.id;
    const separateDraft = pool.createChat(first).chat.id;
    assert.notEqual(draft, separateDraft);
    assert.equal(pool.createChat(draft).chat.id, draft);
  },
);

test(
  "conversation links, chronological transcripts and tool preferences survive web-host reconstruction",
  options,
  async (t) => {
    const { make } = fixture(t);
    const original = make(),
      id = original.snapshot().chatId,
      a = original.forChat(id);
    a.start();
    await until(() => a.snapshot().ready);
    await ask(a, "ask: remember saved project");
    await a.setIntegration("commonplace", true);
    original.close();
    await until(() => !a.snapshot().running);
    const restored = make(),
      loaded = restored.readChat(id);
    assert.equal(loaded.chat.id, id);
    assert.equal(loaded.messages[0].role, "user");
    assert.equal(loaded.messages[1].role, "assistant");
    assert.equal(loaded.messages[0].text, "ask: remember saved project");
    assert.equal(loaded.session.integrations.commonplace, true);
    const next = restored.createChat().chat.id,
      b = restored.forChat(next);
    assert.equal(b.snapshot().integrations.commonplace, true);
    b.start();
    await until(() => b.snapshot().ready);
    assert.equal(b.snapshot().integrations.commonplace, true);
    assert.throws(() => restored.readChat("../escape"), /not found/);
    assert.equal(restored.listChats().length, 2);
  },
);

test(
  "background chat output is scoped and a second chat cannot start a competing workspace task",
  options,
  async (t) => {
    const { make } = fixture(t),
      pool = make(),
      a = pool.forChat(pool.snapshot().chatId);
    a.start();
    await until(() => a.snapshot().ready);
    a.message("ask-approval");
    await until(() => a.snapshot().prompt === "input");
    const id = pool.createChat().chat.id,
      b = pool.forChat(id);
    const incoming = [];
    const off = b.subscribe((event) => incoming.push(event));
    assert.throws(() => b.start(), /Another chat is working/);
    a.input("n\r");
    await until(() => a.snapshot().ready);
    off();
    assert.ok(
      !incoming.some(
        (event) => event.type === "message" || event.type === "output",
      ),
    );
  },
);

test("saved chat context is bounded, quoted, and excludes terminal activity and unrelated conversations", () => {
  const context = restoredChatContext([
    { role: "user", text: "Remember the amber project." },
    {
      role: "assistant",
      text: "Saved project context.",
      activity: "never put raw terminal secrets in context",
    },
    { role: "assistant", text: "", status: "working" },
  ]);
  assert.match(context, /amber project/);
  assert.match(context, /quoted history/);
  assert.ok(!context.includes("terminal secrets"));
  assert.ok(context.length < 19000);
});
