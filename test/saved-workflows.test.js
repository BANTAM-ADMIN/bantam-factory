import assert from "node:assert/strict";
import test from "node:test";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import {
  expandWorkflow,
  workflowCommand,
  workflowStore,
} from "../src/saved-workflows.js";
import { createBantamServer } from "../src/server.js";
import { commandAlias, completeCommand } from "../src/logic/chat-display.js";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "saved-workflows-"));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  return {
    root,
    store: workflowStore(path.join(root, "profile")),
    dir: path.join(root, "profile", "workflows"),
  };
}
test("commands are explicit, never parsed recursively, and shared across sessions", (t) => {
  const { root, store, dir } = fixture(t);
  const run = (s) => workflowCommand(s, store);
  assert.equal(run("show the workflow"), null);
  assert.equal(run("/workflow/month"), null);
  assert.match(run(":workflow").message, /No saved workflows/);
  assert.equal(fs.existsSync(dir), false);
  assert.match(
    run("/workflow save review :network on\nClose the issue.").message,
    /Saved review/,
  );
  assert.match(
    run("/workflow show review").message,
    /:network on\nClose the issue/,
  );
  assert.match(run("/workflow save review Different").message, /in use/);
  assert.deepEqual(workflowStore(path.join(root, "profile")).list(), [
    "review",
  ]);
  const r = run("/workflow run review /quit");
  assert.deepEqual(r, {
    request:
      "Saved workflow (review)\n:network on\nClose the issue.\n\nInput for this run\n/quit",
  });
  assert.equal(workflowCommand(r.request), null);
  assert.equal(run("/workflow run absent").request, undefined);
  assert.match(run(":workflow remove review extra").message, /workflow save/);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(dir).mode & 0o077, 0);
    assert.equal(fs.statSync(path.join(dir, "review.txt")).mode & 0o077, 0);
  }
  assert.match(run("/workflow remove review").message, /Removed/);
  assert.deepEqual(store.list(), []);
});
test("invalid actions, path syntax and control characters never write a prompt", (t) => {
  const { store } = fixture(t);
  for (const name of [
    "../one",
    "/note",
    "note.txt",
    ".",
    "x".repeat(41),
    "A",
    "com1",
    "a b",
    "a/../b",
    23,
    null,
  ])
    assert.throws(() => store.save(name, "test"));
  for (const text of [
    "",
    " \n ",
    "a\u0000b",
    "\x1b[2J",
    "abc\u202etest",
    "\u0007",
    "🤖".repeat(2049),
    {},
    null,
  ])
    assert.throws(() => store.save("item", text));
  for (const s of [
    ":workflow 2",
    ":workflow show",
    ":workflow run",
    ":workflow run ..",
    ":workflow save",
    "/workflow any name",
  ])
    assert.ok(workflowCommand(s, store).message);
  assert.deepEqual(store.list(), []);
  assert.equal(
    expandWorkflow({ name: "ok", text: "test $HOME" }),
    "Saved workflow (ok)\ntest $HOME",
  );
});
test(
  "profile links and duplicate writes cannot replace or read another file",
  { skip: process.platform === "win32" },
  (t) => {
    const { root, dir, store } = fixture(t);
    const other = path.join(root, "other");
    fs.writeFileSync(other, "keep");
    fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync(other, path.join(dir, "link.txt"));
    fs.linkSync(other, path.join(dir, "linked.txt"));
    fs.writeFileSync(path.join(dir, "large.txt"), "x".repeat(8193));
    for (const name of ["link", "linked", "large"]) {
      assert.throws(() => store.show(name));
      assert.throws(() => store.save(name, "replacement"));
      assert.throws(() => store.remove(name));
    }
    fs.renameSync(dir, dir + ".old");
    fs.symlinkSync(dir + ".old", dir);
    assert.throws(() => store.list());
    assert.throws(() => store.save("test", "text"));
    assert.equal(fs.readFileSync(other, "utf8"), "keep");
  },
);
test("slash shortcuts accept whole commands and leave ordinary paths alone", () => {
  for (const s of ["/exit", "/quit", "/QUIT"])
    assert.equal(commandAlias(s), ":q");
  for (const s of [
    "/exit now",
    "/quit/file",
    "/exit.json",
    "/quitter",
    "/workflow/file",
  ])
    assert.equal(commandAlias(s), s);
  assert.equal(commandAlias("/workflow list"), ":workflow list");
  assert.deepEqual(completeCommand("/wor")[0], ["/workflow"]);
  assert.deepEqual(completeCommand("/qu")[0], ["/quit"]);
});
test("chat host requires authorization and only prepares drafts", async (t) => {
  const { store } = fixture(t);
  const server = createBantamServer({
    token: "test-key",
    workflows: store,
    webSession: {
      close() {},
      message() {
        assert.fail("No model request");
      },
    },
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  const base = "http://127.0.0.1:" + server.address().port,
    url = base + "/api/workflows";
  const api = (body) =>
    fetch(url, {
      headers: {
        "x-bantam-token": "test-key",
        "content-type": "application/json",
      },
      ...(body === undefined
        ? {}
        : { method: "POST", body: JSON.stringify(body) }),
    });
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { method: "POST", body: "{}" })).status, 401);
  assert.equal(
    (
      await fetch(url, {
        method: "POST",
        headers: { "x-bantam-token": "test-key" },
        body: "{}",
      })
    ).status,
    415,
  );
  const cookie = (await fetch(base + "/?t=test-key")).headers
    .get("set-cookie")
    .split(";")[0];
  assert.equal(
    (
      await fetch(url, {
        method: "POST",
        body: "{}",
        headers: {
          cookie,
          origin: "https://elsewhere.invalid",
          "content-type": "application/json",
        },
      })
    ).status,
    403,
  );
  assert.equal((await api({ action: "run", name: "review" })).status, 400);
  assert.equal(
    (await api({ action: "save", name: "review", text: "x".repeat(70000) }))
      .status,
    413,
  );
  assert.equal(
    (await api({ action: "save", name: "review", text: "Review the note." }))
      .status,
    201,
  );
  const l = await api();
  assert.equal(l.headers.get("cache-control"), "no-store");
  assert.deepEqual(await l.json(), { names: ["review"] });
  const item = await (
    await api({ action: "show", name: "review", input: "Draft two." })
  ).json();
  assert.equal(
    item.draft,
    workflowCommand(":workflow run review Draft two.", store).request,
  );
  assert.equal((await api({ action: "remove", name: "review" })).status, 200);
  assert.deepEqual(store.list(), []);
});
