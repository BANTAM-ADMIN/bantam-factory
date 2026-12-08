// Runs inside the network-disabled browser cell. Only /site is served.
import http from "node:http";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { Script } from "node:vm";
import { captureStudioViewport } from "./capture.mjs";
import { StudioControls } from "./controls.mjs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const mime = {
  html: "text/html",
  js: "text/javascript",
  mjs: "text/javascript",
  css: "text/css",
  json: "application/json",
  txt: "text/plain",
  svg: "image/svg+xml",
  png: "image/png",
  webp: "image/webp",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  avif: "image/avif",
  woff: "font/woff",
  woff2: "font/woff2",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  wasm: "application/wasm",
  glb: "model/gltf-binary",
};
const server = http.createServer(async (req, res) => {
  try {
    const name =
      decodeURIComponent(new URL(req.url, "http://localhost").pathname).slice(
        1,
      ) || "index.html";
    const file = await fs.realpath(path.join("/site", name));
    if (
      !file.startsWith("/site/") ||
      file
        .slice(6)
        .split("/")
        .some((s) => s.startsWith("."))
    )
      throw Error();
    const type = mime[path.extname(file).slice(1).toLowerCase()];
    if (!type) throw Error();
    const { size } = await fs.stat(file);
    const headers = {
      "Content-Type": type,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Accept-Ranges": "bytes",
    };
    let start = 0,
      end = size - 1;
    if (req.headers.range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
      if (match && (match[1] || match[2])) {
        if (match[1]) {
          start = Number(match[1]);
          if (match[2]) end = Math.min(end, Number(match[2]));
        } else start = Math.max(0, size - Number(match[2]));
      } else start = size;
      if (start > end) {
        res.writeHead(416, { "Content-Range": "bytes */" + size });
        return res.end();
      }
      headers["Content-Range"] = "bytes " + start + "-" + end + "/" + size;
    }
    res.writeHead(req.headers.range ? 206 : 200, {
      ...headers,
      "Content-Length": end - start + 1,
    });
    if (req.method === "HEAD" || !size) return res.end();
    const stream = createReadStream(file, { start, end });
    res.once("close", () => stream.destroy());
    stream.once("error", (error) => res.destroy(error));
    stream.pipe(res);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const chrome = spawn(
  "chromium",
  [
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--disable-background-networking",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--no-first-run",
    "--remote-debugging-pipe",
    "--user-data-dir=/tmp/profile",
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
);
const pending = new Map(),
  errors = [];
let seq = 0,
  buf = "",
  session;
chrome.once("exit", (code, signal) => {
  console.error("Studio Chromium exited with " + (signal ?? "code " + code));
  process.exit(1);
});
chrome.stdio[4].setEncoding("utf8");
chrome.stdio[4].on("data", (chunk) => {
  buf += chunk;
  for (let end; (end = buf.indexOf("\0")) >= 0; ) {
    const m = JSON.parse(buf.slice(0, end));
    buf = buf.slice(end + 1);
    const p = pending.get(m.id);
    if (p) {
      pending.delete(m.id);
      if (m.error) p.reject(Error(p.method + ": " + m.error.message));
      else p.resolve(m.result);
    }
    if (m.method === "Runtime.exceptionThrown" && errors.length < 20)
      errors.push(
        String(
          m.params.exceptionDetails?.exception?.description ??
            m.params.exceptionDetails?.text,
        ).slice(0, 600),
      );
  }
});
function send(method, params = {}, sessionId = session, timeoutMs = 10000) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Error(method + " timed out"));
    }, timeoutMs);
    pending.set(id, {
      method,
      resolve(value) {
        clearTimeout(timer);
        resolve(value);
      },
      reject(error) {
        clearTimeout(timer);
        reject(error);
      },
    });
    chrome.stdio[3].write(
      JSON.stringify({ id, method, params, sessionId }) + "\0",
    );
  });
}
const { targetId } = await send("Target.createTarget", { url: "about:blank" });
session = (await send("Target.attachToTarget", { targetId, flatten: true }))
  .sessionId;
await send("Page.enable");
await send("Page.bringToFront");
await send("Runtime.enable");
let width, height;
const keys = {
  Enter: 13,
  Space: 32,
  Tab: 9,
  Escape: 27,
  ArrowUp: 38,
  ArrowDown: 40,
  ArrowRight: 39,
  ArrowLeft: 37,
  Backspace: 8,
};
// Keep one evaluation per page so another tool turn can collect its original result.
const controls = new StudioControls(send);
let activeProbe;
let missedFrames = 0;
function startProbe(expression) {
  let code = "(\n" + expression + "\n)";
  try { new Script(code); } catch { code = expression; }
  const source = JSON.stringify(code + "\n//# sourceURL=" + origin + "/studio-probe.js");
  const operation = { expression, status: "pending" };
  operation.completion = send("Runtime.evaluate", {
    expression: `(async () => String(JSON.stringify(await eval(${source})) ?? "undefined").slice(0, 4096))()`,
    awaitPromise: true, returnByValue: true, timeout: 4500,
  }, session, 20000).then(({ result, exceptionDetails }) => {
    if (exceptionDetails) {
      operation.status = "error";
      operation.error = String(exceptionDetails.exception?.description || exceptionDetails.text).slice(0, 600);
    } else {
      operation.status = "complete";
      operation.value = result.value;
    }
  }, error => {
    // The renderer can still have timers queued. Require a fresh document before further input.
    operation.status = "expired";
    operation.error = error.message;
  });
  return operation;
}

function probeProgress() {
  if (activeProbe.status === "expired")
    return { probeStatus: "expired", nextAction: "Open or reload the page before starting another action.", probeError: activeProbe.error };
  return { probeStatus: activeProbe.status === "pending" ? "pending" : "ready",
    nextAction: "Use resume to collect the original probe, or reload to discard it." };
}

async function collectProbe(waitMs) {
  let timer;
  try {
    await Promise.race([activeProbe.completion, new Promise(resolve => { timer = setTimeout(resolve, waitMs); })]);
  } finally { clearTimeout(timer); }
  if (["pending", "expired"].includes(activeProbe.status)) return probeProgress();
  if (activeProbe.status === "error") return { probeStatus: "error", probeError: activeProbe.error };
  return { probe: activeProbe.value, probeStatus: "complete" };
}

async function act(a) {
  let observation = {};
  if (activeProbe && !["resume", "open", "reload", "look", "controls"].includes(a.action)) {
    observation = { ...probeProgress(), actionApplied: false };
  } else if (a.action === "open") {
    width = a.width;
    height = a.height;
    errors.length = 0;
    await send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const url = new URL(a.entry, origin + "/");
    if (url.origin !== origin) throw Error("Open a project entry");
    const result = await send("Page.navigate", { url: url.href });
    if (result.errorText) throw Error(result.errorText);
    controls.clear();
    activeProbe = undefined;
  } else if (a.action === "probe" || a.action === "resume") {
    const waitMs = a.probeWaitMs ?? 3000;
    if (!Number.isInteger(waitMs) || waitMs < 100 || waitMs > 12000)
      throw Error("probeWaitMs must be between 100 and 12000");
    if (a.action === "probe") activeProbe = startProbe(a.expression);
    if (!activeProbe) throw Error("No browser probe to resume");
    observation = await collectProbe(waitMs);
    if (a.action === "resume" && observation.probeStatus === "complete")
      observation.probeExpression = activeProbe.expression;
  } else if (["look", "controls"].includes(a.action) && activeProbe) {
    observation = probeProgress();
  } else if (a.action === "click" || a.action === "text") {
    let target = a;
    if (a.ref) {
      try { target = await controls.resolveTarget(a.ref, a.action === "text"); }
      catch (error) {
        observation = { actionApplied: false, controlError: error.message,
          nextAction: "Inspect the refreshed controls and frame. Use a reachable control or report what prevents the interaction." };
      }
    }
    if (observation.actionApplied !== false) {
      if (a.action === "text") await send("Input.insertText", { text: a.text });
      else {
        const { x, y } = target;
        if (x < 0 || x >= width || y < 0 || y >= height)
          throw Error("Click outside viewport");
        for (const type of ["mousePressed", "mouseReleased"])
          await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
      }
    }
  } else if (a.action === "key") {
    const key = a.key;
    if (!Object.hasOwn(keys, key) && !/^[a-z0-9]$/i.test(key))
      throw Error("Unrecognized key");
    const data = {
      key: key === "Space" ? " " : key,
      code:
        key.length === 1
          ? /\d/.test(key)
            ? "Digit" + key
            : "Key" + key.toUpperCase()
          : key,
      windowsVirtualKeyCode: keys[key] ?? key.toUpperCase().charCodeAt(0),
    };
    await send("Input.dispatchKeyEvent", { type: "keyDown", ...data });
    try {
      await delay(a.holdMs ?? 60);
    } finally {
      await send("Input.dispatchKeyEvent", { type: "keyUp", ...data });
    }
  } else if (a.action === "scroll")
    await send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: width / 2,
      y: height / 2,
      deltaX: 0,
      deltaY: a.delta,
    });
  else if (a.action === "reload") {
    await send("Page.reload", { ignoreCache: true });
    controls.clear();
    activeProbe = undefined;
  } else if (!["look", "controls"].includes(a.action)) throw Error("Unknown browser action");
  await delay(a.waitMs ?? 250);
  if (a.action === "controls" || a.includeControls || observation.controlError) {
    try { observation.controls = await controls.snapshot(a.controlsOffset); }
    catch (error) { observation.controlsError = error.message; }
  }
  const shot = await captureStudioViewport(send, session);
  if (["complete", "error"].includes(observation.probeStatus)) activeProbe = undefined;
  missedFrames = shot.frameError ? missedFrames + 1 : 0;
  if (shot.frameError) {
    observation.actionApplied ??= true;
    const recovery = missedFrames > 1
      ? "Frame capture is still failing. Open or reload the page to restore the viewport."
      : "Use look to retry the screenshot without repeating the action.";
    observation.nextAction = [observation.nextAction, recovery].filter(Boolean).join(" ");
  }
  return {
    ...(shot.data ? { data: shot.data } : { frameError: shot.frameError }),
    mimeType: "image/jpeg",
    width,
    height,
    errors: errors.slice(),
    ...observation,
  };
}
for await (const line of createInterface({ input: process.stdin })) {
  try {
    console.log(JSON.stringify(await act(JSON.parse(line))));
  } catch (e) {
    console.log(JSON.stringify({ error: e.message }));
  }
}
await new Promise((resolve) => process.stdout.write("", resolve));
chrome.kill();
server.close();
