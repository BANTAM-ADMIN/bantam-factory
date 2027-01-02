// BANTAM web UI server — a small, dependency-free HTTP host so you can drive the agent
// from a phone or another machine on the LAN and watch it work turn by turn.
//
// Decoupled from the agent internals on purpose: the caller supplies `getStatus()` and
// `runTask(opts, onEvent)`; this module only speaks HTTP, streams the run as newline-delimited
// JSON, and gates the API behind a token. It executes real tasks (which run shell in BANTAM's
// sandbox), so it must never be reachable without the token.

import { modelingWorkerPreference, saveModelingWorker } from "./logic/modeling-worker-setting.js";
import { imageWorkerSettings, saveImageWorker } from "./logic/image-worker-setting.js";
import http from "node:http";
import os from "node:os";
import fs from "node:fs";
import { randomBytes } from "node:crypto";
import { workflowStore, expandWorkflow } from "./saved-workflows.js";
import { createWebChats } from "./web-chats.js";
import { createWebIntegrations } from "./web-integrations.js";
import {
  listWorkspaceFiles,
  readWorkspaceFile,
  saveWorkspaceImage,
} from "./web-files.js";

const HTML_PATH = new URL("./webui.html", import.meta.url);
const WEB_VERSION = JSON.parse(
  fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version;
const WEB_ASSETS = new Map([
  ["web-workflows.js", [new URL("./web-workflows.js", import.meta.url), "text/javascript"]],
  ["webui.js", [new URL("./webui.js", import.meta.url), "text/javascript"]],
  ["xterm.js", [new URL("./web-assets/xterm.js", import.meta.url), "text/javascript"]],
  ["addon-fit.js", [new URL("./web-assets/addon-fit.js", import.meta.url), "text/javascript"]],
  ["webui.css", ["./webui.css", "text/css"]],
  ...["manrope-400.woff2", "manrope-700.woff2"].map((name) => [
    name, [`../site/fonts/${name}`, "font/woff2"],
  ]),
  ...[
    "xterm.css",
    "manrope-400.ttf",
    "manrope-700.ttf",
    "barlow-condensed-800.ttf",
    "bantam-mark.svg",
    "bantam-mark-original.svg",
    "bantam.svg",
  ].map((name) => [
    name,
    [
      `./web-assets/${name}`,
      name.endsWith(".css")
          ? "text/css"
          : name.endsWith(".svg")
            ? "image/svg+xml"
            : "font/ttf",
    ],
  ]),
]);
// Read fresh per request — a local single-user tool, so the cost is nil and UI edits go live on reload.
function readHtml() {
  try {
    return fs.readFileSync(HTML_PATH, "utf8");
  } catch {
    return "<!doctype html><meta charset=utf-8><title>BANTAM</title><p>webui.html not found</p>";
  }
}

function clip(s, n) {
  s = String(s ?? "");
  return s.length > n ? `${s.slice(0, n)}\n… (+${s.length - n} more chars)` : s;
}
function pickAction(a) {
  if (!a || typeof a !== "object") return null;
  const o = { a: a.a };
  if (typeof a.p === "string") o.p = a.p;
  if (a.c != null) o.c = String(a.c).slice(0, 240);
  if (typeof a.q === "string") o.q = a.q.slice(0, 200);
  return o;
}

/** Non-internal IPv4 addresses, so the launcher can print a URL a phone can reach. */
export function lanAddresses() {
  const out = [];
  const ifs = os.networkInterfaces();
  for (const name of Object.keys(ifs)) {
    for (const ni of ifs[name] || [])
      if (ni.family === "IPv4" && !ni.internal) out.push(ni.address);
  }
  return out;
}

export function createBantamServer({
  token,
  getStatus,
  runTask,
  listDir,
  setWorkspace,
  webSession = null,
  workflows = null,
  maxBody = 200_000,
}) {
  let busy = false;
  const browserSession = randomBytes(24).toString("hex");
  const setBrowserSession = (res) =>
    res.setHeader(
      "set-cookie",
      "bantam_web_session=" +
        browserSession +
        "; Path=/; HttpOnly; SameSite=Strict",
    );
  const streams = new Set();
  const integrations = webSession
    ? createWebIntegrations({ session: webSession })
    : null;
  const server = http.createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url, "http://localhost");
    } catch {
      res.writeHead(400);
      return res.end("bad request");
    }
    const p = url.pathname;
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("x-frame-options", "DENY");

    if (req.method === "GET" && (p === "/" || p === "/index.html")) {
      if (token && url.searchParams.get("t") === token) setBrowserSession(res);
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      return res.end(readHtml());
    }

    if (req.method === "GET" && p.startsWith("/assets/")) {
      const asset = WEB_ASSETS.get(p.slice(8));
      if (!asset) {
        res.writeHead(404);
        return res.end("not found");
      }
      try {
        const data = fs.readFileSync(new URL(asset[0], import.meta.url));
        res.writeHead(200, {
          "content-type": `${asset[1]}${asset[1].startsWith("text/") ? "; charset=utf-8" : ""}`,
          "cache-control": "no-cache",
        });
        return res.end(data);
      } catch {
        res.writeHead(404);
        return res.end("asset not found");
      }
    }

    // Everything under /api requires the token (query ?t= or x-bantam-token header).
    if (p.startsWith("/api/")) {
      const t = url.searchParams.get("t") || req.headers["x-bantam-token"];
      const cookieAuthorized =
        !!token &&
        String(req.headers.cookie || "")
          .split(";")
          .some(
            (value) => value.trim() === "bantam_web_session=" + browserSession,
          );
      if ((!token || t !== token) && !cookieAuthorized) {
        res.writeHead(401, { "content-type": "text/plain" });
        return res.end("unauthorized");
      }
      if (
        cookieAuthorized &&
        t !== token &&
        !["GET", "HEAD"].includes(req.method) &&
        req.headers.origin &&
        req.headers.origin !==
          (req.socket.encrypted ? "https://" : "http://") + req.headers.host
      ) {
        res.writeHead(403);
        return res.end("origin not allowed");
      }
      if (token && t === token) setBrowserSession(res);
    }

    let session = webSession;
    try {
      if (webSession?.forChat)
        session = webSession.forChat(
          req.headers["x-bantam-chat"] ||
            url.searchParams.get("chat") ||
            undefined,
        );
    } catch (error) {
      res.writeHead(404, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: error.message }));
    }
    if (p === "/api/workflows") {
      const reply = (status, data) => {
        if (res.writableEnded) return;
        res.writeHead(status, {
          "content-type": "application/json",
          "cache-control": "no-store",
        });
        res.end(JSON.stringify(data));
      };
      if (!webSession) return reply(503, { error: "Start the chat host first." });
      const failed = (e) => reply(400, { error: e.code ? "Cannot open saved workflows." : e.message });
      if (req.method === "GET") {
        try { return reply(200, { names: (workflows ?? workflowStore()).list() }); }
        catch (e) { return failed(e); }
      }
      if (req.method !== "POST") return reply(405, { error: "Use GET or POST." });
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? ""))
        return reply(415, { error: "Expected JSON." });
      const chunks = [];
      let bytes = 0;
      req.on("data", chunk => {
        bytes += chunk.length;
        if (bytes > 65536) return reply(413, { error: "Workflow request too large." });
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (res.writableEnded) return;
        try {
          const { action, name, text, input = "" } = JSON.parse(Buffer.concat(chunks).toString("utf8")) ?? {};
          const store = workflows ?? workflowStore();
          if (action === "save") return reply(201, store.save(name, text));
          if (action === "remove") return reply(200, store.remove(name));
          if (action === "show" && typeof input === "string") {
            const item = store.show(name);
            return reply(200, { ...item, draft: expandWorkflow(item, input) });
          }
          reply(400, { error: "Select a workflow action." });
        } catch (e) {
          if (e instanceof SyntaxError) return reply(400, { error: "Invalid JSON." });
          failed(e);
        }
      });
      return;
    }
    if (p === "/api/chats" || p.startsWith("/api/chats/")) {
      const json = (status, value) => {
        res.writeHead(status, {
          "content-type": "application/json",
          "cache-control": "no-store",
        });
        res.end(JSON.stringify(value));
      };
      if (!webSession?.listChats)
        return json(503, {
          error: "Restart the web host to enable saved conversations.",
        });
      try {
        if (req.method === "GET" && p === "/api/chats")
          return json(200, {
            chats: webSession.listChats(),
            currentChatId: session.snapshot().chatId,
          });
        if (req.method === "POST" && p === "/api/chats/new")
          return json(200, webSession.createChat(session.snapshot().chatId));
        if (req.method === "GET")
          return json(
            200,
            webSession.readChat(
              decodeURIComponent(p.slice("/api/chats/".length)),
            ),
          );
        return json(405, { error: "Method not allowed." });
      } catch (error) {
        return json(404, { error: error.message });
      }
    }

    if (req.method === "GET" && p === "/api/status") {
      Promise.resolve()
        .then(getStatus)
        .then((s) => {
          res.writeHead(200, {
            "content-type": "application/json",
            "cache-control": "no-store",
          });
          res.end(
            JSON.stringify({
              ...s,
              version: WEB_VERSION,
              session: session?.snapshot() ?? null,
              webTerminal: !!session,
            }),
          );
        })
        .catch((e) => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: String(e?.message || e) }));
        });
      return;
    }

    if (p === "/api/settings/image-worker" || p === "/api/settings/modeling-worker") {
      const modeling = p.endsWith("/modeling-worker");
      const current = () => modeling ? { worker: modelingWorkerPreference() } : imageWorkerSettings();
      const reply = (status, value) => {
        res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify(value));
      };
      if (req.method === "GET") return reply(200, current());
      if (req.method !== "POST") return reply(405, { error: "Expected GET or POST" });
      let body = "";
      req.on("data", bytes => {
        if (res.writableEnded) return;
        body += bytes;
        if (body.length > 8192) reply(413, { error: "Settings request is too large" });
      });
      req.on("end", () => {
        if (res.writableEnded) return;
        try {
          const { worker, comfyConfig } = JSON.parse(body);
          if (modeling) saveModelingWorker(worker);
          else saveImageWorker(worker, undefined, { comfyConfig });
          reply(200, current());
        }
        catch (e) { reply(400, { error: e.message }); }
      });
      return;
    }

    if (p === "/api/integrations" || p.startsWith("/api/integrations/")) {
      const json = (status, value) => {
        res.writeHead(status, {
          "content-type": "application/json",
          "cache-control": "no-store",
        });
        res.end(JSON.stringify(value));
      };
      if (!integrations)
        return json(503, { error: "Integrations are unavailable." });
      if (req.method === "GET" && p === "/api/integrations") {
        integrations
          .list(session)
          .then((value) => json(200, value))
          .catch((error) => json(400, { error: error.message }));
        return;
      }
      if (
        req.method !== "POST" ||
        ![
          "/api/integrations/test",
          "/api/integrations/action",
          "/api/integrations/toggle",
        ].includes(p)
      )
        return json(404, { error: "Unknown integration operation." });
      let body = "",
        oversized = false;
      req.setEncoding("utf8");
      req.on("data", (chunk) => {
        if (oversized) return;
        body += chunk;
        if (body.length > 8192) {
          oversized = true;
          body = "";
          json(413, { error: "Request is too large." });
        }
      });
      req.on("end", async () => {
        if (oversized) return;
        try {
          const value = JSON.parse(body || "{}");
          const result = p.endsWith("/test")
            ? await integrations.test(value.id, session)
            : p.endsWith("/toggle")
              ? await integrations.toggle(value.id, value.enabled, session)
              : integrations.action(value.id, value.action, session);
          json(200, result);
        } catch (error) {
          json(400, { error: error.message });
        }
      });
      return;
    }

    if (["/api/files", "/api/file", "/api/upload"].includes(p)) {
      const json = (status, value) => {
        res.writeHead(status, {
          "content-type": "application/json",
          "cache-control": "no-store",
        });
        res.end(JSON.stringify(value));
      };
      if (!session)
        return json(503, { error: "Workspace file tools are unavailable." });
      const root = session.snapshot().workspace;
      if (req.method === "GET" && p !== "/api/upload") {
        try {
          if (p === "/api/files")
            return json(
              200,
              listWorkspaceFiles(root, url.searchParams.get("path") || "."),
            );
          const file = readWorkspaceFile(
            root,
            url.searchParams.get("path") || ".",
          );
          res.writeHead(200, {
            "content-type": file.type,
            "content-length": file.data.length,
            "cache-control": "no-store",
            "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
            "content-security-policy": "default-src 'none'; sandbox",
          });
          return res.end(file.data);
        } catch (error) {
          return json(400, { error: error.message });
        }
      }
      if (req.method === "POST" && p === "/api/upload") {
        const chunks = [];
        let size = 0;
        req.on("data", (chunk) => {
          size += chunk.length;
          if (size <= 10_000_000) chunks.push(chunk);
          else if (!res.writableEnded) {
            chunks.length = 0;
            json(413, { error: "Images must be under 10 MB." });
          }
        });
        req.on("end", () => {
          if (size > 10_000_000) return;
          try {
            return json(
              200,
              saveWorkspaceImage(
                root,
                Buffer.concat(chunks),
                req.headers["content-type"],
              ),
            );
          } catch (error) {
            return json(400, { error: error.message });
          }
        });
        return;
      }
      return json(405, { error: "Method not allowed." });
    }

    if (p.startsWith("/api/session") || p === "/api/factory") {
      if (!session) {
        res.writeHead(503);
        return res.end("web terminal unavailable");
      }
      const json = (status, value) => {
        res.writeHead(status, {
          "content-type": "application/json",
          "cache-control": "no-store",
        });
        res.end(JSON.stringify(value));
      };
      if (req.method === "GET" && p === "/api/session/events") {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-store",
          "x-accel-buffering": "no",
        });
        res.flushHeaders();
        const send = (event) => {
          if (res.destroyed || res.writableEnded) return;
          if (res.writableLength > 2_500_000) {
            res.destroy();
            return;
          }
          res.write(`id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`);
        };
        const after =
          Number(
            req.headers["last-event-id"] || url.searchParams.get("after"),
          ) || 0;
        res.write(
          `data: ${JSON.stringify({ type: "state", session: session.snapshot() })}\n\n`,
        );
        const unsubscribe = session.subscribe(send, after);
        res.write(
          `data: ${JSON.stringify({ type: "state", session: session.snapshot() })}\n\n`,
        );
        const heartbeat = setInterval(
          () => res.write(": heartbeat\n\n"),
          15000,
        );
        heartbeat.unref();
        streams.add(res);
        res.once("close", () => {
          clearInterval(heartbeat);
          unsubscribe();
          streams.delete(res);
        });
        return;
      }
      if (req.method === "GET" && p === "/api/session")
        return json(200, session.snapshot());
      if (req.method === "GET" && p === "/api/session/messages")
        return json(200, { messages: session.messages?.() || [] });
      if (req.method === "GET" && p === "/api/factory") {
        session
          .inspectFactory(
            url.searchParams.get("view") || "list",
            url.searchParams.get("job") || "",
          )
          .then((result) => json(200, result))
          .catch((error) => json(400, { error: error.message }));
        return;
      }
      if (
        req.method !== "POST" ||
        ![
          "/api/session/start",
          "/api/session/input",
          "/api/session/message",
          "/api/session/resize",
          "/api/session/stop",
        ].includes(p)
      ) {
        return json(404, { error: "Unknown session operation." });
      }
      let body = "",
        oversized = false;
      req.setEncoding("utf8");
      req.on("data", (chunk) => {
        body += chunk;
        if (Buffer.byteLength(body) > maxBody) {
          oversized = true;
          body = "";
          if (!res.writableEnded)
            json(413, { error: "Request body is too large." });
        }
      });
      req.on("end", async () => {
        if (oversized) return;
        try {
          const value = JSON.parse(body || "{}");
          if (!value || Array.isArray(value) || typeof value !== "object")
            throw new Error("Expected a JSON object.");
          if (p.endsWith("/start")) {
            if (busy) return json(409, { error: "A task is already running." });
            await integrations.prepare(session);
            return json(200, session.start(value));
          }
          if (p.endsWith("/input")) session.input(value.data);
          else if (p.endsWith("/message")) {
            await integrations.prepare(session);
            session.message(value.text);
          } else if (p.endsWith("/resize"))
            session.resize(value.cols, value.rows);
          else session.close();
          return json(200, { ok: true, session: session.snapshot() });
        } catch (error) {
          return json(400, { error: String(error.message || error) });
        }
      });
      return;
    }

    if (req.method === "GET" && p === "/api/ls" && listDir) {
      Promise.resolve(listDir(url.searchParams.get("dir")))
        .then((r) => {
          res.writeHead(200, {
            "content-type": "application/json",
            "cache-control": "no-store",
          });
          res.end(JSON.stringify(r ?? {}));
        })
        .catch((e) => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: String(e?.message || e) }));
        });
      return;
    }

    if (req.method === "POST" && p === "/api/workspace" && setWorkspace) {
      if (busy || session?.snapshot().running) {
        res.writeHead(409, { "content-type": "application/json" });
        return res.end(
          JSON.stringify({
            ok: false,
            error: "End the current session before changing workspace.",
          }),
        );
      }
      let body = "";
      req.on("data", (c) => {
        body += c;
        if (body.length > 8192) req.destroy();
      });
      req.on("end", async () => {
        let dir;
        try {
          dir = JSON.parse(body || "{}").dir;
        } catch {
          res.writeHead(400);
          return res.end("bad json");
        }
        if (busy || session?.snapshot().running) {
          res.writeHead(409, { "content-type": "application/json" });
          return res.end(
            JSON.stringify({
              ok: false,
              error: "End the current session before changing workspace.",
            }),
          );
        }
        const r = await Promise.resolve()
          .then(() => setWorkspace(dir))
          .then((r) => {
            if (r?.ok && r.path) session?.setWorkspace(r.path);
            return r;
          })
          .catch((e) => ({ ok: false, error: String(e?.message || e) }));
        res.writeHead(r?.ok ? 200 : 400, {
          "content-type": "application/json",
          "cache-control": "no-store",
        });
        res.end(JSON.stringify(r ?? { ok: false, error: "unknown" }));
      });
      return;
    }

    if (req.method === "POST" && p === "/api/run") {
      if (busy || session?.snapshot().running) {
        res.writeHead(409, { "content-type": "text/plain" });
        return res.end("a run is already in progress — one at a time");
      }
      let body = "";
      req.on("data", (c) => {
        body += c;
        if (body.length > maxBody) req.destroy();
      });
      req.on("end", async () => {
        let opts;
        try {
          opts = JSON.parse(body || "{}");
        } catch {
          res.writeHead(400, { "content-type": "text/plain" });
          return res.end("bad json");
        }
        const task = String(opts.task || "").trim();
        if (!task) {
          res.writeHead(400, { "content-type": "text/plain" });
          return res.end("task is required");
        }
        if (busy || session?.snapshot().running) {
          res.writeHead(409);
          return res.end("a run is already in progress — one at a time");
        }

        busy = true;
        res.writeHead(200, {
          "content-type": "application/x-ndjson",
          "cache-control": "no-store",
          "x-accel-buffering": "no",
          connection: "keep-alive",
        });
        const send = (o) => {
          try {
            res.write(JSON.stringify(o) + "\n");
          } catch {
            /* client gone */
          }
        };
        const ac = new AbortController();
        // Abort the run only when the RESPONSE connection drops (client navigated away / hit Stop).
        // Listening on the request stream would fire as soon as the body is consumed and kill the run.
        res.on("close", () => {
          if (!res.writableEnded) ac.abort();
        });

        const onEvent = (e) => {
          switch (e.type) {
            case "turn_start":
              send({ t: "turn_start", turn: e.turn });
              break;
            case "action":
              if (e.reasoning)
                send({ t: "reasoning", text: clip(e.reasoning, 600) });
              if (e.action?.a === "respond") {
                // BANTAM answering a question/greeting — the reply text IS the point; show it as prose.
                send({ t: "answer", text: clip(e.action.text || "", 5000) });
              } else {
                send({ t: "action", action: pickAction(e.action) });
                if (e.action?.a === "done" && e.action.summary)
                  send({ t: "summary", text: clip(e.action.summary, 800) });
              }
              break;
            case "observation":
              if (e.observation)
                send({ t: "observation", obs: clip(e.observation, 4000) });
              break;
            case "activity":
              if (e.label) send({ t: "activity", label: e.label });
              break;
            case "auto_verify":
              send({ t: "auto_verify", verdict: e.verdict });
              break;
            case "test_diagnosis":
            case "teacher_diagnosis":
              send({ t: e.type, test: e.test });
              break;
            case "done_rejected":
              send({ t: "done_rejected", gate: e.gate });
              break;
            default:
              break; // the rest of BANTAM's rich event stream is not surfaced in the phone UI
          }
        };

        try {
          const result = await runTask(
            {
              task,
              verify: opts.verify || null,
              maxTurns: Number(opts.maxTurns) || 30,
              signal: ac.signal,
            },
            onEvent,
          );
          send({
            t: "result",
            pass: !!result.pass,
            status: result.status,
            turns: result.turns ?? 0,
            durationMs: result.durationMs ?? 0,
          });
        } catch (err) {
          send({
            t: "result",
            pass: false,
            status: "error",
            turns: 0,
            error: String(err?.message || err),
          });
        } finally {
          busy = false;
          try {
            res.end();
          } catch {
            /* already closed */
          }
        }
      });
      return;
    }

    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  });
  const close = server.close.bind(server);
  server.close = (...args) => {
    for (const res of streams) res.end();
    webSession?.close();
    integrations?.close();
    return close(...args);
  };
  return server;
}

export function startBantamServer(opts) {
  const webSession = opts.webSession ?? createWebChats();
  const server = createBantamServer({ ...opts, webSession });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, opts.host, () => resolve(server));
  });
}
