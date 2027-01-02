import assert from "node:assert/strict";
import { test } from "node:test";
import { createBantamServer } from "../src/server.js";

async function fixture(t) {
  let running = false,
    inputs = [],
    workspace = "/tmp";
  const listeners = new Set();
  const session = {
    snapshot: () => ({ running, workspace, generation: 1 }),
    start: () => {
      if (running) throw new Error("already connected");
      running = true;
      return session.snapshot();
    },
    close: () => {
      running = false;
    },
    input: (data) => {
      if (typeof data !== "string") throw new Error("text required");
      inputs.push(data);
    },
    resize: () => {},
    setWorkspace: (dir) => {
      workspace = dir;
    },
    subscribe: (fn) => {
      listeners.add(fn);
      fn({ id: 1, type: "output", data: "bantam ❯ " });
      return () => listeners.delete(fn);
    },
    inspectFactory: async () => ({ jobs: [] }),
  };
  const server = createBantamServer({
    token: "secret",
    webSession: session,
    getStatus: () => ({ model: "local" }),
    runTask: async () => ({ pass: true, status: "done" }),
    listDir: () => ({ dir: "/tmp", entries: [] }),
    setWorkspace: (dir) => ({ ok: true, path: dir }),
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  const base = "http://127.0.0.1:" + server.address().port;
  const api = (route, body) =>
    fetch(base + "/api/" + route, {
      headers: {
        "x-bantam-token": "secret",
        "content-type": "application/json",
      },
      ...(body === undefined
        ? {}
        : { method: "POST", body: JSON.stringify(body) }),
    });
  return { server, base, api, session, inputs, listeners };
}

test("the web frontend serves local assets and gates every session and factory endpoint", async (t) => {
  const { base, api } = await fixture(t);
  const page = await fetch(base);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /id="terminalShortcut"/);
  assert.doesNotMatch(html, /xterm\.js|xterm\.css|addon-fit\.js/);
  for (const route of [
    "session",
    "session/events",
    "session/messages",
    "integrations",
    "factory",
    "status",
    "ls",
    "files",
    "file",
  ])
    assert.equal((await fetch(base + "/api/" + route)).status, 401);
  for (const route of [
    "session/start",
    "session/input",
    "session/message",
    "integrations/test",
    "integrations/action",
    "session/resize",
    "session/stop",
    "upload",
  ])
    assert.equal(
      (await fetch(base + "/api/" + route, { method: "POST", body: "{}" }))
        .status,
      401,
    );
  for (const asset of [
    "webui.js",
    "webui.css",
    "xterm.js",
    "addon-fit.js",
    "manrope-400.ttf",
    "manrope-400.woff2",
    "manrope-700.woff2",
    "bantam-mark-original.svg",
    "xterm.css",
    "bantam-mark.svg",
    "bantam.svg",
  ])
    assert.equal((await fetch(base + "/assets/" + asset)).status, 200);
  assert.equal((await fetch(base + "/assets/web-session.js")).status, 404);
  const status = await (await api("status")).json();
  assert.equal(status.webTerminal, true);
  assert.equal(status.session.running, false);
  assert.equal(
    (await fetch(base)).headers.get("referrer-policy"),
    "no-referrer",
  );
});

test("web session controls preserve exclusivity with legacy tasks and workspace changes", async (t) => {
  const { api, inputs } = await fixture(t);
  assert.equal((await api("session/start", {})).status, 200);
  assert.equal((await api("session/start", {})).status, 400);
  assert.equal((await api("workspace", { dir: "/other" })).status, 409);
  assert.equal((await api("run", { task: "a competing task" })).status, 409);
  assert.equal(
    (await api("session/input", { data: ":team status\r" })).status,
    200,
  );
  assert.deepEqual(inputs, [":team status\r"]);
  assert.equal((await api("session/input", {})).status, 400);
  assert.equal((await api("session/input", null)).status, 400);
  await api("session/stop", {});
  assert.equal((await api("workspace", { dir: "/other" })).status, 200);
  assert.equal((await (await api("session")).json()).workspace, "/other");
  const task = await api("run", { task: "test legacy run" });
  assert.match(await task.text(), /"status":"done"/);
});

test("SSE clients get output replay; disconnecting leaves the CLI session alive", async (t) => {
  const { base, api, session, listeners } = await fixture(t);
  await api("session/start", {});
  const response = await fetch(base + "/api/session/events?t=secret");
  assert.match(response.headers.get("content-type"), /event-stream/);
  const reader = response.body.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  assert.match(first, /bantam ❯/);
  assert.match(first, /"type":"state"/);
  await reader.cancel();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(session.snapshot().running, true);
  assert.equal(listeners.size, 0);
});

test("authenticated browser sessions keep root and conversation links working without a repeated URL token", async (t) => {
  const { base } = await fixture(t);
  const opened = await fetch(base + "/?t=secret");
  const cookieHeader = opened.headers.get("set-cookie");
  assert.match(cookieHeader, /HttpOnly; SameSite=Strict/);
  const cookie = cookieHeader.split(";")[0];
  assert.equal(
    (await fetch(base + "/api/session", { headers: { cookie } })).status,
    200,
  );
  assert.equal(
    (
      await fetch(base + "/api/session", {
        headers: { cookie: "bantam_web_session=invalid" },
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await fetch(base + "/api/session/start", {
        method: "POST",
        headers: {
          cookie,
          origin: "https://unrelated.example",
          "content-type": "application/json",
        },
        body: "{}",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fetch(base + "/api/session/start", {
        method: "POST",
        headers: { cookie, origin: base, "content-type": "application/json" },
        body: "{}",
      })
    ).status,
    200,
  );
});
