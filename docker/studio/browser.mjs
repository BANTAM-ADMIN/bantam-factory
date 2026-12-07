// Runs inside the network-disabled browser cell. Only /site is served.
import http from "node:http";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { Script } from "node:vm";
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
chrome.once("exit", () => process.exit(1));
chrome.stdio[4].setEncoding("utf8");
chrome.stdio[4].on("data", (chunk) => {
  buf += chunk;
  for (let end; (end = buf.indexOf("\0")) >= 0; ) {
    const m = JSON.parse(buf.slice(0, end));
    buf = buf.slice(end + 1);
    const p = pending.get(m.id);
    if (p) {
      pending.delete(m.id);
      if (m.error) p.reject(Error(m.error.message));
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
async function act(a) {
  let probe;
  if (a.action === "open") {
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
  } else if (a.action === "probe") {
    // Parse here only. All execution, including local module imports, stays inside the page.
    let code = "(\n" + a.expression + "\n)";
    try { new Script(code); } catch { code = a.expression; }
    const source = JSON.stringify(code + "\n//# sourceURL=" + origin + "/studio-probe.js");
    const { result, exceptionDetails } = await send("Runtime.evaluate", {
      expression: `(async () => {
        let timer;
        try {
          const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(Error("Browser probe exceeded 3 seconds")), 3000); });
          const value = await Promise.race([eval(${source}), deadline]);
          return String(JSON.stringify(value) ?? "undefined").slice(0, 4096);
        } finally { clearTimeout(timer); }
      })()`,
      awaitPromise: true,
      returnByValue: true,
      timeout: 4500,
    });
    if (exceptionDetails)
      throw Error(
        String(
          exceptionDetails.exception?.description || exceptionDetails.text,
        ).slice(0, 600),
      );
    probe = result.value;
  } else if (a.action === "click") {
    if (a.x < 0 || a.x >= width || a.y < 0 || a.y >= height)
      throw Error("Click outside viewport");
    for (const type of ["mousePressed", "mouseReleased"])
      await send("Input.dispatchMouseEvent", {
        type,
        x: a.x,
        y: a.y,
        button: "left",
        clickCount: 1,
      });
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
  } else if (a.action === "text")
    await send("Input.insertText", { text: a.text });
  else if (a.action === "scroll")
    await send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: width / 2,
      y: height / 2,
      deltaX: 0,
      deltaY: a.delta,
    });
  else if (a.action === "reload")
    await send("Page.reload", { ignoreCache: true });
  else if (a.action !== "look") throw Error("Unknown browser action");
  await delay(a.waitMs ?? 250);
  const options = { format: "jpeg", quality: 78, captureBeyondViewport: false };
  let shot;
  try {
    shot = await send("Page.captureScreenshot", options, session, 4000);
  } catch {
    // The compositor can miss an idle headless surface. Capture the viewport
    // without dispatching the click/key a second time or resetting the session.
    shot = await send(
      "Page.captureScreenshot",
      { ...options, fromSurface: false },
      session,
      4000,
    );
  }
  return {
    data: shot.data,
    mimeType: "image/jpeg",
    width,
    height,
    errors: errors.slice(),
    probe,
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
