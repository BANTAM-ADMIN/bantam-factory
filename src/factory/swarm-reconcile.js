import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { writeTextAtomic } from "../atomic-file.js";
import { checkSources, handoffTest, readSwarmPlan, swarmDependencies } from "./swarm-cell.js";
import { FactoryStore } from "./store.js";

function readJobCandidate(dir, owners) {
  const store = new FactoryStore(path.dirname(path.dirname(dir)));
  const events = store.load(path.basename(dir));
  if (!["job.blocked", "job.released"].includes(events.at(-1).type))
    throw Error("swarm job has not finished: " + dir);
  const route = events.find(event => event.type === "route.plan")?.payload;
  const expected = new Set(owners.map(m => m.id));
  const planned = route?.stations.filter(station => station.id !== "release") ?? [];
  if (route?.taskFamily !== "swarm-es-modules" || planned.length !== expected.size || planned.some(s => !expected.has(s.id)))
    throw Error("swarm job must have exactly the current plan's owners: " + dir);

  const stations = new Map(), artifacts = new Map(), accepted = new Map();
  for (const { type, payload } of events) {
    const attempt = payload.stationAttempt;
    if (type === "station.started") stations.set(attempt, payload.routeStationId);
    if (type === "station.completed") artifacts.set(attempt, payload.artifactRefs[0]);
    if (type === "station.released") accepted.set(stations.get(attempt), artifacts.get(attempt));
  }
  return new Map(owners.map(({ id }) => {
    if (!accepted.has(id)) throw Error("swarm job has no accepted file for " + id + ": " + dir);
    const product = store.getEvidence(accepted.get(id));
    if (product?.file !== id + ".mjs" || typeof product.source !== "string")
      throw Error("invalid accepted swarm file for " + id + ": " + dir);
    return [id, Buffer.from(product.source)];
  }));
}

export function readSwarmCandidate(dir, owners) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  if (path.basename(path.dirname(dir)) === "swarm" && entries.some(e => e.name === "result.json" && e.isFile()))
    return readJobCandidate(dir, owners);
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

export function readSwarmAcceptanceTest(file) {
  if (file === undefined) return undefined;
  const source = fs.readFileSync(file, "utf8");
  if (!source.trim()) throw Error("empty acceptance test");
  return source;
}

export async function reconcileSwarmCandidates({ file, baseDir, peerDir, output, signal, verifier, acceptanceTest }) {
  const plan = readSwarmPlan(file);
  acceptanceTest ??= plan.acceptance;
  baseDir = fs.realpathSync(baseDir);
  if (peerDir) peerDir = fs.realpathSync(peerDir);
  output = path.join(fs.realpathSync(path.dirname(output)), path.basename(output));
  if ([baseDir, peerDir].some(dir => dir && (output === dir || output.startsWith(dir + path.sep))))
    throw Error("output directory must be outside both input candidates");
  if (fs.existsSync(output)) throw Error("output directory already exists: " + output);
  const base = readSwarmCandidate(baseDir, plan.modules);
  const byId = new Map(plan.modules.map(m => [m.id, m]));
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-reconcile-"));
  const result = { status: "held", candidate: null, strategy: null, adopted: [], checks: {} };
  if (acceptanceTest !== undefined) result.acceptanceSha256 = createHash("sha256").update(acceptanceTest).digest("hex");

  async function verify(sources, body) {
    signal?.throwIfAborted();
    const receipt = await checkSources(sources, body, verifier, scratch, signal);
    if (!["pass", "fail", "timeout", "output-limit"].includes(receipt.status))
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
  async function assess(sources, owners = Object.create(null)) {
    for (const m of plan.modules) owners[m.id] ??= await verifyOwner(m, sources);
    const release = Object.values(owners).every(passes) ? await verify(sources, plan.finalCheck) : null;
    const acceptance = release?.pass && acceptanceTest !== undefined ? await verify(sources, acceptanceTest) : null;
    return { owners, release, ...(acceptance && { acceptance }), pass: release?.pass === true && (!acceptance || acceptance.pass) };
  }

  async function trySharedDependency(mixed, peer, checks) {
    const prior = checks.mixed ?? checks.base;
    const failing = plan.modules.filter(m => !passes(prior.owners[m.id]));
    if (!failing.length) return null;
    const scopes = failing.map(m => swarmDependencies(m, byId, id => mixed.get(id)));
    // A single upstream change can only repair owners that all receive that file.
    for (const [id, current] of scopes[0]) {
      if (current.equals(peer.get(id)) || !passes(checks.peer.owners[id]) || !scopes.every(scope => scope.has(id))) continue;
      const trial = new Map(mixed);
      trial.set(id, peer.get(id));
      const consumer = failing[0];
      const checked = await verifyOwner(consumer, trial);
      const receipt = { dependency: id, consumer: consumer.id, ...checked };
      (checks.dependencyTrials ??= []).push(receipt);
      if (!passes(checked)) continue;
      const owners = Object.create(null);
      owners[consumer.id] = checked;
      const verification = await assess(trial, owners);
      if (verification.pass) {
        if (checks.mixed) checks.initialMixed = checks.mixed;
        checks.mixed = verification;
        return trial;
      }
      receipt.verification = verification;
    }
    return null;
  }

  let reservedOutput = false;
  try {
    const checks = result.checks;
    checks.base = await assess(base);
    let selected;
    if (checks.base.pass) {
      selected = base;
      result.strategy = "base";
    } else if (peerDir) {
      const peer = readSwarmCandidate(peerDir, plan.modules);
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
      if (!selected) {
        selected = await trySharedDependency(mixed, peer, checks);
        if (selected) result.strategy = "mixed";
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
