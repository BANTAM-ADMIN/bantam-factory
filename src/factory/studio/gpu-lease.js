import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

export function gpuLeasePath() {
  return path.join(
    process.env.XDG_RUNTIME_DIR ||
      path.join(os.tmpdir(), "bantam-" + process.getuid()),
    "bantam-studio-gpu.lock",
  );
}
// The admission lock keeps a stream of short reads from starving a queued render.
// Linux releases both locks on process exit. The holder reads until its parent closes stdin.
export async function withGpuRead(work, signal, { register = false } = {}) {
  if (process.platform !== "linux") return work();
  const file = gpuLeasePath();
  if (!register && !fs.existsSync(file)) return work();
  signal?.throwIfAborted();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const sh =
    'set -e; exec 9>"$1.admission" 8>"$1"; flock -x 9; flock -s 8; flock -u 9; echo ready; cat >/dev/null';
  const lock = spawn("sh", ["-c", sh, "studio-lock", file], {
    stdio: ["pipe", "pipe", "ignore"],
  });
  let acquired = false;
  const abort = () => {
    if (!acquired) {
      lock.stdin.end();
      lock.kill();
    }
  };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    await new Promise((resolve, reject) => {
      lock.once("error", reject);
      lock.once("exit", () => reject(Error("GPU lease closed")));
      lock.stdout.once("data", () => {
        acquired = true;
        resolve();
      });
    });
    signal?.throwIfAborted();
    return await work();
  } finally {
    signal?.removeEventListener("abort", abort);
    lock.stdin.end();
  }
}
