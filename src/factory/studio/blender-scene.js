import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { solveCloth } from "./nedo.js";
import { sitePath } from "./files.js";

const run = promisify(execFile);
const mib = 1024 * 1024;
const sceneBytes = 96 * mib;

// Only the candidate and its recipe enter the sandbox. Copy outputs through bounded pipes.
export async function blenderScene(session, args, signal) {
  const { script, blend, frames = [] } = args;
  const cloth = blend !== undefined;
  if (cloth && !session.config.nedo) throw Error("Configure the NeDO worker before baking clothing");
  const entry = cloth ? blend : script;
  const sceneFile = entry.endsWith(".blend");
  if (!sceneFile && (cloth || !entry.endsWith(".py")))
    throw Error(cloth ? "Supply a candidate .blend file" : "Supply a candidate .py recipe or .blend scene");
  const input = sitePath(session.site, entry, { textOnly: !sceneFile });
  if (frames.some(f => !Number.isInteger(f)) || new Set(frames).size !== frames.length)
    throw Error("Supply distinct integer timeline frames");
  const stat = await fs.stat(input);
  if (!stat.isFile() || stat.size > (sceneFile ? sceneBytes : 256 * 1024)) throw Error("Scene input exceeds its size limit");
  const id = randomUUID();
  const name = "bantam-blender-" + id;
  const dir = await fs.mkdtemp(path.join(session.dir, "scene-"));
  const image = process.env.BANTAM_STUDIO_BLENDER_IMAGE || "bantam/studio-blender:1";
  const timeout = AbortSignal.timeout(cloth ? 260000 : 120000);
  const bounded = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const docker = (args, opts = {}) => run("docker", args, { signal: bounded, maxBuffer: mib, ...opts });
  try {
    if (!cloth) {
      const recipe = path.join(dir, "recipe.py");
      if (sceneFile) await fs.writeFile(recipe, "import bpy\nbpy.ops.wm.open_mainfile(filepath=" + JSON.stringify("/project/" + entry) + ")\n");
      else await fs.copyFile(input, recipe);
    }
    await docker(["run", "--detach", "--pull=never", "--name", name, "--network=none", "--read-only",
      "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=192", "--memory=4g", "--cpus=4",
      "--user", String(process.getuid?.() ?? 65534) + ":" + String(process.getgid?.() ?? 65534),
      "--tmpfs", "/tmp:rw,nosuid,nodev,size=384m,mode=1777", "-e", "HOME=/tmp",
      "-v", session.site + ":/project:ro", "-v", dir + ":/in:ro", image, "sleep", cloth ? "290" : "150"]);
    const read = async (file, limit) => (await docker(["exec", name, "cat", "/tmp/" + file],
      { encoding: "buffer", maxBuffer: limit })).stdout;
    const command = ["exec", name, "blender", "--background", "--factory-startup", "--disable-autoexec", "-noaudio",
      "--threads", "4", "--python-exit-code", "1", ...(cloth ? ["/project/" + blend] : [])];
    const settings = JSON.stringify({ garment: args.garment, pins: args.pins, colliders: args.colliders });
    let physics;
    if (cloth) {
      await docker([...command, "--python", "/opt/bantam/cloth.py", "--", settings]);
      const timing = JSON.parse(await read("timing.json", 4096));
      for (const file of ["garment.npz", "body.npz"]) await fs.writeFile(path.join(dir, file), await read(file, 32 * mib));
      physics = { ...timing, ...await solveCloth(session.config.nedo, dir, { ...timing, fabric: args.fabric }, bounded) };
    }
    await docker([...command, "--python", "/opt/bantam/render.py", "--", cloth ? settings : "recipe", JSON.stringify({ frames, renderer: args.renderer ?? "eevee" })]);
    const spec = session.blenderReview?.spec;
    let checks;
    if (spec && (cloth || spec.stage === "scene")) {
      await fs.writeFile(path.join(dir, "checks.json"), JSON.stringify(spec));
      await fs.copyFile(new URL("./blender-check.py", import.meta.url), path.join(dir, "check.py"));
      await docker(["exec", name, "blender", "--background", "--factory-startup", "--disable-autoexec", "-noaudio",
        "--threads", "4", "--python-exit-code", "1", "/tmp/result/scene.blend", "--python", "/in/check.py"]);
      checks = JSON.parse(await read("result/checks.json", 128 * 1024));
      await fs.writeFile(path.join(dir, "checks.json"), JSON.stringify({ spec, results: checks }, null, 2));
      await fs.unlink(path.join(dir, "check.py"));
    }
    const blendBytes = await read("result/scene.blend", sceneBytes);
    const png = await read("result/preview.png", 4 * mib);
    if (blendBytes.toString("ascii", 0, 7) !== "BLENDER" || !png.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")))
      throw Error("Blender returned an invalid scene or preview");
    const info = JSON.parse(await read("result/info.json", 32768));
    await fs.writeFile(path.join(dir, "scene.blend"), blendBytes);
    await fs.writeFile(path.join(dir, "preview.png"), png);
    if (cloth) {
      for (const file of ["garment.npz", "body.npz", "solve", "plan.yaml"])
        await fs.rm(path.join(dir, file), { force: true, recursive: true });
      await fs.writeFile(path.join(dir, "physics.json"), JSON.stringify({ ...args, ...physics }, null, 2));
    }
    const rev = "assets/scenes/" + id;
    const dest = path.dirname(sitePath(session.site, rev + "/scene.blend"));
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.rename(dir, dest);
    return { frames: info.frames, range: info.range, objects: info.objects, armatures: info.armatures,
      ...(checks && { checks, checkReport: rev + "/checks.json" }),
      skinnedMeshes: info.skinnedMeshes, blend: rev + "/scene.blend", preview: rev + "/preview.png",
      ...(sceneFile && { inputScene: entry }),
      ...(cloth ? { physics, report: rev + "/physics.json" } : { recipe: rev + "/recipe.py" }), image: { type: "image", mimeType: "image/png", data: png.toString("base64") } };
  } catch (error) {
    if (bounded.aborted) throw bounded.reason;
    if (error.code === 137) throw Error("Blender was killed during scene processing. Reduce the scene's texture sizes or subdivision levels, or try the CPU Cycles renderer.");
    const log = [error.stderr, error.stdout].filter(Boolean).join("\n").trim();
    if (/No such image|Unable to find image/i.test(log)) throw Error("Build the Studio Blender image with docker build -t " + image + " docker/studio-blender");
    throw Error((log || error.message).slice(-2200));
  } finally {
    await run("docker", ["rm", "-f", name], { timeout: 6000 }).catch(() => {});
    await fs.rm(dir, { recursive: true, force: true });
  }
}
