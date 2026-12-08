import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFile, fork } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { sitePath } from "./files.js";

const run = promisify(execFile);
const script = name => fileURLToPath(new URL(name, import.meta.url));

// One warm WASM instance per Studio participant; each evaluation starts a fresh geometry session.
export class ScultaWorker {
  async evaluate(dir, view, signal) {
    signal?.throwIfAborted();
    if (!this.child) {
      const child = fork(new URL("./sculta-runner.mjs", import.meta.url), [], {
        execArgv: ["--wasm-max-mem-pages=8192", "--max-old-space-size=192"],
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
      this.child = child;
      child.once("exit", () => { if (this.child === child) this.child = null; });
    }
    const child = this.child;
    return new Promise((resolve, reject) => {
      let stopped;
      const stop = reason => { stopped = reason; this.close(); };
      const abort = () => stop(signal.reason ?? Error("Modeling cancelled"));
      const timer = setTimeout(() => stop(Error("Sculta evaluation exceeded 20 seconds")), 20000);
      const clean = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        child.off("exit", exited).off("error", failed).off("message", received);
      };
      const failed = error => {
        clean();
        if (this.child === child) this.close();
        reject(stopped || error);
      };
      const exited = () => failed(Error("Sculta worker exited"));
      const received = reply => {
        clean();
        if (stopped || reply.error) reject(stopped || Error(reply.error));
        else resolve(reply.result);
      };
      signal?.addEventListener("abort", abort, { once: true });
      child.once("exit", exited).once("error", failed).once("message", received);
      child.send({ dir, view }, error => { if (error && child === this.child) failed(error); });
    });
  }
  close() {
    this.child?.kill("SIGKILL");
    this.child = null;
  }
}

export async function modelAsset(session, args, signal) {
  const { action, name, source, view = "iso" } = args;
  if (action === "guide") return session.sculta.evaluate(session.dir, "guide", signal);
  if (action === "blender" && session.config.modelingWorker !== "sculta-blender")
    throw Error("Enable Sculta + Blender in Settings to use the Blender handoff");
  if (!/^[a-z0-9][a-z0-9_-]{0,47}$/.test(name ?? "")) throw Error("Supply a short lowercase asset name");
  if (action === "blender" && view === "quad") throw Error("Choose a single Blender camera view, such as iso");
  const previous = session.models.get(name);
  if (!source && !previous) throw Error("Supply the complete Sculta-Pipe source on the first build");
  const dir = await fs.mkdtemp(path.join(session.dir, "model-"));
  try {
    if (source) await fs.writeFile(path.join(dir, "source.sculta"), source);
    else await fs.copyFile(sitePath(session.site, previous.sourceFile), path.join(dir, "source.sculta"));
    const start = performance.now();
    let geometry;
    if (action === "blender") {
      await fs.copyFile(sitePath(session.site, previous.glb), path.join(dir, "model.glb"));
      geometry = previous.geometry;
    } else {
      try { geometry = await session.sculta.evaluate(dir, view, signal); }
      catch (error) {
        if (previous && !signal?.aborted) throw Error(error.message + ". Last accepted source: " + previous.sourceFile, { cause: error });
        throw error;
      }
    }
    const geometryMs = Math.round(performance.now() - start);
    let blenderMs;
    if (action === "blender") {
      const handoff = performance.now();
      try {
        await run(process.env.BANTAM_BLENDER_BIN || "blender",
          ["--background", "--factory-startup", "--disable-autoexec", "-noaudio", "--threads", "4",
            "--python-exit-code", "1", "--python", script("./blender-preview.py"), "--", view],
          { cwd: dir, signal, timeout: 90000, killSignal: "SIGKILL", maxBuffer: 2 * 1024 * 1024 });
      } catch (error) {
        if (error.code === "ENOENT") throw Error("Install Blender or set BANTAM_BLENDER_BIN to its executable");
        throw Error("Blender handoff failed: " + (error.stderr || error.stdout || error.message).slice(-1600));
      }
      blenderMs = Math.round(performance.now() - handoff);
    }
    const rev = "assets/models/" + name + "-" + randomUUID();
    const preview = action === "blender" ? "blender.png" : "preview.png";
    const image = await fs.readFile(path.join(dir, preview));
    const sourceFile = rev + "/source.sculta";
    const dest = path.dirname(sitePath(session.site, sourceFile));
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.rename(dir, dest);
    const glb = rev + "/model.glb";
    session.models.set(name, { sourceFile, glb, geometry });
    return {
      ...geometry, name, sourceFile, glb, preview: rev + "/" + preview, geometryMs,
      ...(action === "blender" && { blend: rev + "/scene.blend", blenderMs }),
      image: { type: "image", mimeType: "image/png", data: image.toString("base64") },
    };
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
