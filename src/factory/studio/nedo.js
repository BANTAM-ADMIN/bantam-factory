import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gpuLeasePath, withGpuRead } from "./gpu-lease.js";

const run = promisify(execFile);

export async function solveCloth({ root, python }, work, { start, end, fps, fabric = "medium" }, signal) {
  if (!Number.isInteger(start) || !Number.isInteger(end) || end <= start || end - start > 479 || !(fps >= 1 && fps <= 60))
    throw Error("Invalid cloth timeline");
  const materials = {
    light: { density: 0.15, tri_ke: 30, tri_ka: 42, edge_ke: 0.00002, friction: 0.45 },
    medium: { density: 0.22, tri_ke: 18, tri_ka: 32, edge_ke: 0.00025, friction: 0.35 },
    structured: { density: 0.27, tri_ke: 36, tri_ka: 55, edge_ke: 0.0007, friction: 0.48 },
  };
  if (!Object.hasOwn(materials, fabric)) throw Error("Choose light, medium or structured fabric");
  const substeps = Math.ceil(240 / fps);
  const plan = {
    base_config: path.join(root, "config.yaml"), sequence: ".",
    solver: { iterations: 6, query_radius: 0.008, filter_rings: 1 },
    physics: { dt: 1 / (fps * substeps), body_contact_radius: 0.004, body_contact_stiffness: 2000 },
    material: materials[fabric],
    attachment_stiffness: 1000, steps: (end - start) * substeps, save_stride: substeps, check_stride: substeps * 4,
  };
  await fs.writeFile(path.join(work, "plan.yaml"), JSON.stringify(plan));
  const lock = gpuLeasePath() + ".cloth";
  await fs.mkdir(path.dirname(lock), { recursive: true, mode: 0o700 });
  await withGpuRead(() => run("flock", ["--no-fork", "-x", "-w", "60", lock, python, path.join(root, "infer.py"),
    "--config", path.join(work, "plan.yaml"), "--weights", path.join(root, "checkpoints", "2026-12-05.pt"),
    "--output", path.join(work, "solve")], {
    cwd: root, signal, killSignal: "SIGKILL", timeout: 180000, maxBuffer: 2 * 1024 * 1024,
    env: { ...process.env, OMP_NUM_THREADS: "2" },
  }), signal, { register: true });
  const output = path.join(work, "solve");
  const result = JSON.parse(await fs.readFile(path.join(output, "result.json"), "utf8"));
  if (result.status !== "complete" || result.steps !== plan.steps) throw Error("NeDO returned a partial rollout");
  let rows;
  try {
    rows = (await fs.readFile(path.join(output, "metrics.jsonl"), "utf8")).trim().split("\n").map(row => JSON.parse(row));
    if (rows.some(row => ![row.edge_p99, row.bad_edge_fraction, row.body_max_depth_mm].every(Number.isFinite)))
      throw Error("Missing solver measurements");
  } catch (error) {
    throw Error("NeDO produced incomplete or nonfinite measurements. Inspect the initial garment fit, attachment group and animated collision surfaces before retrying.", { cause: error });
  }
  return { fabric, steps: result.steps, seconds: result.seconds, peakBodyDepthMm: Math.max(...rows.map(r => r.body_max_depth_mm)),
    maximumEdgeP99: Math.max(...rows.map(r => r.edge_p99)), badEdgeFraction: Math.max(...rows.map(r => r.bad_edge_fraction)) };
}
