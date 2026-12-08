import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { writeTextAtomic } from "../atomic-file.js";
import { runFactoryVerifier } from "./coding-cell.js";
import { checkSources, handoffTest, readSwarmPlan, swarmDependencies } from "./swarm-cell.js";

function readCandidate(dir, owners) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const names = new Set(owners.map(m => m.id + ".mjs"));
  if (entries.length !== names.size || entries.some(e => !e.isFile() || !names.has(e.name)))
    throw Error("expected exactly the plan's regular .mjs files in " + dir);
  return new Map(owners.map(({ id }) => {
    const fd = fs.openSync(path.join(dir, id + ".mjs"), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      if (!fs.fstatSync(fd).isFile()) throw Error("expected a regular file for " + id);
      return [id, fs.readFileSync(fd)];
    } finally { fs.closeSync(fd); }
  }));
}

export async function reconcileSwarmCandidates({ file, baseDir, peerDir, output, signal, verifier = runFactoryVerifier }) {
  const plan = readSwarmPlan(file);
  baseDir = fs.realpathSync(baseDir);
  peerDir = fs.realpathSync(peerDir);
  output = path.join(fs.realpathSync(path.dirname(output)), path.basename(output));
  if ([baseDir, peerDir].some(dir => output === dir || output.startsWith(dir + path.sep)))
    throw Error("output directory must be outside both input candidates");
  if (fs.existsSync(output)) throw Error("output directory already exists: " + output);
  const base = readCandidate(baseDir, plan.modules);
  const byId = new Map(plan.modules.map(m => [m.id, m]));
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-reconcile-"));
  const result = { status: "held", candidate: null, strategy: null, adopted: [], checks: {} };

  async function verify(sources, body) {
    signal?.throwIfAborted();
    const receipt = await checkSources(sources, body, verifier, scratch, signal);
    if (!["pass", "fail"].includes(receipt.status))
      throw Error("verification " + receipt.status + ": " + receipt.detail);
    return receipt;
  }
  async function verifyOwner(m, sources) {
    const files = swarmDependencies(m, byId, id => sources.get(id));
    files.set(m.id, sources.get(m.id));
    const check = await verify(files, m.check);
    if (check.pass && m.handoffExample)
      return { check, handoff: await verify(files, handoffTest(m.id, m.handoffExample)) };
    return { check };
  }
  const passes = owner => owner.check.pass && (owner.handoff?.pass ?? true);
  async function assess(sources) {
    const owners = Object.create(null);
    for (const m of plan.modules) owners[m.id] = await verifyOwner(m, sources);
    const release = Object.values(owners).every(passes) ? await verify(sources, plan.finalCheck) : null;
    return { owners, release, pass: release?.pass === true };
  }

  let reservedOutput = false;
  try {
    const checks = result.checks;
    checks.base = await assess(base);
    let selected;
    if (checks.base.pass) {
      selected = base;
      result.strategy = "base";
    } else {
      const peer = readCandidate(peerDir, plan.modules);
      checks.peer = await assess(peer);
      const mixed = new Map(base);
      const visited = new Set();
      // Repair dependencies first. A passing dependent can often keep its original bytes.
      async function consider(id) {
        if (visited.has(id)) return;
        const m = byId.get(id);
        for (const dependency of m.deps) await consider(dependency);
        visited.add(id);
        if (base.get(id).equals(peer.get(id)) || !passes(checks.peer.owners[id])) return;
        const deps = swarmDependencies(m, byId, dep => mixed.get(dep));
        const changedDeps = [...deps].some(([dep, bytes]) => !bytes.equals(base.get(dep)));
        const current = changedDeps ? await verifyOwner(m, mixed) : checks.base.owners[id];
        if (!passes(current)) mixed.set(id, peer.get(id));
      }
      for (const m of plan.modules) await consider(m.id);
      const changed = [...mixed].filter(([id, bytes]) => !bytes.equals(base.get(id)));
      if (changed.length) {
        const matchesPeer = [...mixed].every(([id, bytes]) => bytes.equals(peer.get(id)));
        checks.mixed = matchesPeer ? checks.peer : await assess(mixed);
        if (checks.mixed.pass) {
          selected = mixed;
          result.strategy = matchesPeer ? "peer" : "mixed";
        }
      }
      if (!selected && checks.peer.pass) {
        selected = peer;
        result.strategy = "peer";
      }
    }
    signal?.throwIfAborted();
    fs.mkdirSync(output); // Exclusive even if a second caller finished verification concurrently.
    reservedOutput = true;
    if (selected) {
      const stage = fs.mkdtempSync(path.join(output, ".candidate-"));
      try {
        result.hashes = Object.create(null);
        for (const [id, bytes] of selected) {
          fs.writeFileSync(path.join(stage, id + ".mjs"), bytes);
          result.hashes[id] = createHash("sha256").update(bytes).digest("hex");
          if (!base.get(id).equals(bytes)) result.adopted.push(id);
        }
        const candidate = path.join(output, "candidate");
        fs.renameSync(stage, candidate);
        result.candidate = candidate;
        result.status = "verified";
      } finally { fs.rmSync(stage, { recursive: true, force: true }); }
    }
    writeTextAtomic(path.join(output, "result.json"), JSON.stringify(result, null, 2) + "\n");
    return result;
  } catch (error) {
    if (reservedOutput) fs.rmSync(output, { recursive: true, force: true });
    throw error;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
