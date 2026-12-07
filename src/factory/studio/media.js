import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { acquireExclusiveFileLock } from "../../exclusive-file-lock.js";
import { bantamConfigDirectory } from "../../config-directory.js";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { gpuLeasePath } from "./gpu-lease.js";
import { ComfyClient, readComfyConfig, renderWorkflow } from "../../logic/comfyui-client.js";
import { resolveComfyDimensions } from "../../logic/comfyui-image.js";
import { randomInt, randomUUID } from "node:crypto";
import { defaultCodexModel } from "../../codex-models.js";
import { CodexAppServer } from "../../codex-transport.js";
import {
  sizeDirective,
  validateImageSize,
  imageWorkerTimeouts,
} from "../../logic/codex-image.js";
import { sitePath } from "./files.js";

export async function withStudioCodexImageSlot(work, signal) {
  for (;;) {
    signal?.throwIfAborted();
    for (let i = 0; i < 3; i++) {
      let lock;
      try {
        lock = acquireExclusiveFileLock(
          path.join(
            bantamConfigDirectory(),
            "runtime",
            "studio-codex-" + i + ".lock",
          ),
          { kind: "studio-codex-image" },
        );
      } catch (e) {
        if (e.code === "ELOCKED") continue;
        throw e;
      }
      try {
        return await work();
      } finally {
        lock.release();
      }
    }
    await delay(150, undefined, { signal: signal ?? undefined });
  }
}
function target(site, ext) {
  const name = "assets/generated/" + randomUUID() + ext;
  const file = sitePath(site, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return { name, file };
}
function reference(site, name) {
  if (!name) return undefined;
  const file = sitePath(site, name);
  if (
    !/\.(png|jpe?g|webp)$/i.test(file) ||
    !fs.statSync(file).isFile() ||
    fs.statSync(file).size > 24 * 1024 ** 2
  )
    throw Error("Expected a project PNG, JPEG or WebP up to 24 MiB");
  return file;
}
async function codexImage(site, item, signal) {
  const checked = validateImageSize(item.size);
  if (!checked.ok) throw Error(checked.error);
  const source = reference(site, item.source);
  const scratch = fs.mkdtempSync(
    path.join(os.tmpdir(), "bantam-studio-image-"),
  );
  const model =
    process.env.BANTAM_CODEX_IMAGE_MODEL || defaultCodexModel().model;
  const runtime = new CodexAppServer({
    cwd: scratch,
    model,
    effort: "medium",
    threadMode: "ephemeral",
    ...imageWorkerTimeouts(),
  });
  try {
    const result = await runtime.generateImage(
      item.prompt + sizeDirective(checked.size, item.quality),
      { model, signal, references: source ? [source] : [] },
    );
    const ext = path.extname(result.savedPath).toLowerCase();
    if (![".png", ".jpg", ".jpeg", ".webp"].includes(ext))
      throw Error("Unexpected Codex image format");
    const dest = target(site, ext);
    fs.copyFileSync(result.savedPath, dest.file, fs.constants.COPYFILE_EXCL);
    return { path: dest.name, provider: "codex" };
  } finally {
    runtime.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
async function localBatch(site, root, items, signal) {
  const script = fileURLToPath(new URL("./cui_batch.py", import.meta.url));
  signal?.throwIfAborted();
  {
    const spool = fs.mkdtempSync(
      path.join(os.tmpdir(), "bantam-studio-render-"),
    );
    try {
      // Once a handoff starts it must restore the GPU even when its client disconnects.
      const child = spawn(
        process.env.BANTAM_CUI_PYTHON || "python3",
        [script, root, site, spool, gpuLeasePath()],
        { stdio: ["pipe", "pipe", "pipe"] },
      );
      let err = "",
        report,
        copies,
        readError;
      child.stderr.on("data", (b) => {
        err = (err + b).slice(-2000);
      });
      const closed = once(child, "close");
      const incoming = createInterface({ input: child.stdout });
      incoming.on("line", (line) => {
        try {
          const msg = JSON.parse(line);
          if (msg.readyAssets) {
            copies = Promise.all(
              msg.readyAssets.map(async (row) => {
                if (row.status !== "done")
                  return { error: row.detail, provider: "local" };
                if (!/^[a-f0-9]{32}$/.test(row.id))
                  throw Error("Unexpected renderer artifact id");
                const ext = row.kind === "video" ? ".mp4" : ".png",
                  dest = target(site, ext);
                await fs.promises.copyFile(
                  path.join(spool, row.id + ext),
                  dest.file,
                  fs.constants.COPYFILE_EXCL,
                );
                return { path: dest.name, provider: "local" };
              }),
            ).catch((e) => {
              readError = e;
            });
          } else if (msg.handoff) report = msg;
        } catch (e) {
          readError = e;
        }
      });
      child.stdin.on("error", () => {});
      child.stdin.end(JSON.stringify(items));
      const [code] = await closed;
      const assets = await copies;
      if (code !== 0) throw Error("Local media: " + err.trim());
      if (readError) throw readError;
      if (!report || assets?.length !== items.length)
        throw Error("Incomplete local media result");
      return { assets, handoff: report.handoff };
    } finally {
      fs.rmSync(spool, { recursive: true, force: true });
    }
  }
}
async function workflowImage(site, item, config, signal) {
  const client = new ComfyClient(config);
  const deadline = AbortSignal.any([AbortSignal.timeout(config.timeoutMs), ...(signal ? [signal] : [])]);
  deadline.throwIfAborted();
  if (item.source && !config.bindings.image)
    throw Error("To edit an image, configure bindings.image for the workflow's image input");
  const id = randomUUID();
  const graph = renderWorkflow(config, {
    prompt: item.prompt, seed: randomInt(2 ** 32), prefix: "bantam/" + id,
    ...resolveComfyDimensions(item, config),
  });
  if (item.source) {
    const [node, input] = config.bindings.image;
    graph[node].inputs[input] = await client.uploadImage(reference(site, item.source), deadline);
  }
  deadline.throwIfAborted();
  let pending = id;
  const files = [];
  try {
    pending = await client.submit(graph, id);
    const result = await client.wait(pending, deadline);
    pending = null;
    const images = config.outputs.flatMap(node => result.outputs?.[node]?.images || []);
    if (!images.length) throw Error("Workflow completed without images at its configured output nodes");
    for (const image of images) {
      const query = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder || "", type: image.type || "output" });
      const { data, extension } = await client.request("/view?" + query, { binary: true, signal: deadline });
      const out = target(site, extension);
      files.push(out);
      await fs.promises.writeFile(out.file, data, { flag: "wx" });
    }
    const paths = files.map(out => out.name);
    return { provider: "local", backend: "comfyui", path: paths[0], ...(paths.length > 1 && { paths }) };
  } catch (error) {
    for (const out of files) await fs.promises.rm(out.file, { force: true });
    if (pending) {
      try { await client.cancel(pending, AbortSignal.timeout(config.cleanupTimeoutMs)); }
      catch (cleanup) { throw Error(error.message + "; job cleanup: " + cleanup.message); }
    }
    throw error;
  }
}
export async function makeStudioMedia(site, items, config, signal) {
  const local = [], portable = [], remote = [];
  const configFile = config.comfyConfig;
  let workflow;
  for (const [i, item] of items.entries()) {
    reference(site, item.source);
    const worker = item.kind === "video" ? "local" : config.imageWorker;
    if (config.imageWorker === "off")
      throw Error("Image worker is turned off in Settings");
    if (!["codex", "local"].includes(worker))
      throw Error("Select an image worker in Settings");
    if (worker === "codex") {
      if (!config.codex || item.kind === "video")
        throw Error("Codex image provider unavailable for this request");
      if (!validateImageSize(item.size).ok) throw Error("Invalid Codex size");
      remote.push([i, item]);
    } else if (item.kind === "image" && configFile) {
      workflow ??= readComfyConfig(process.cwd(), { BANTAM_COMFYUI_CONFIG: configFile });
      portable.push([i, item]);
    } else {
      if (!config.cuiRoot)
        throw Error(
          "Configure a ComfyUI workflow for local images or set BANTAM_CUI_ROOT for CUI images and H3 video",
        );
      local.push([i, item]);
    }
  }
  const assets = Array(items.length);
  let handoff;
  await Promise.all([
    ...portable.map(async ([i, item]) => {
      try { assets[i] = await workflowImage(site, item, workflow, signal); }
      catch (e) { assets[i] = { provider: "local", backend: "comfyui", error: e.message }; }
    }),
    ...remote.map(async ([i, item]) => {
      try {
        assets[i] = await withStudioCodexImageSlot(
          () => codexImage(site, item, signal),
          signal,
        );
      } catch (e) {
        assets[i] = { provider: "codex", error: e.message };
      }
    }),
    ...(local.length
      ? [
          localBatch(
            site,
            config.cuiRoot,
            local.map((pair) => pair[1]),
            signal,
          )
            .then((r) => {
              handoff = r.handoff;
              local.forEach(([i], j) => {
                assets[i] = r.assets[j];
              });
            })
            .catch((e) => {
              for (const [i] of local)
                assets[i] = { provider: "local", error: e.message };
            }),
        ]
      : []),
  ]);
  return { assets, ...(handoff && { handoff }) };
}
