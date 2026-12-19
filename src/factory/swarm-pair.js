import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { reuseGuidance } from "../reuse-guidance.js";
import { writeTextAtomic } from "../atomic-file.js";
import { checkSources, localSwarmWorker, readSwarmPlan, runFactorySwarm, swarmDependencies } from "./swarm-cell.js";
import { readSwarmAcceptanceTest, readSwarmCandidate, reconcileSwarmCandidates } from "./swarm-reconcile.js";

function save(file, value) {
  writeTextAtomic(file, JSON.stringify(value, null, 2) + "\n");
}

function publicAssignment(plan) {
  const { requirements, publicReview, sharedDirection, sharedExample } = plan.modules[0];
  return {
    requirements, publicReview, sharedDirection, sharedExample,
    modules: plan.modules.map(({ id, brief, deps, handoff, handoffExample }) => ({
      id, brief, dependsOn: deps, handoff, handoffExample,
    })),
  };
}

function snapshotPlan(plan, dir) {
  const folder = path.join(dir, "plan");
  fs.mkdirSync(folder);
  const snapshot = publicAssignment(plan);
  for (const [index, m] of snapshot.modules.entries()) {
    m.test = m.id + ".check.mjs";
    fs.writeFileSync(path.join(folder, m.test), plan.modules[index].check);
  }
  const releaseTest = "release.check.mjs";
  fs.writeFileSync(path.join(folder, releaseTest), plan.finalCheck);
  const file = path.join(folder, "plan.json");
  save(file, { schema: 1, ...snapshot, releaseTest });
  return file;
}

async function outputBudget(worker, messages, limit, signal) {
  if (!Number.isSafeInteger(worker.contextTokens)) return limit;
  const text = messages.map(m => m.content).join("\n");
  const tokens = worker.countTokens ? await worker.countTokens(text, signal) : Buffer.byteLength(text);
  return Math.min(limit, worker.contextTokens - tokens - 128);
}

async function buildSolo({ plan, file, dir, worker, maxTokens, signal, verifier, result }) {
  const ids = plan.modules.map(m => m.id);
  const assignment = JSON.stringify(publicAssignment(plan));
  const responseSchema = { name: "project_sources", strict: true, schema: {
    type: "object", additionalProperties: false, required: ids,
    properties: Object.fromEntries(ids.map(id => [id, { type: "string", description: "Complete JavaScript source for " + id + ".mjs" }])),
  } };
  let feedback = "", limit = maxTokens;
  for (let attempt = 1; attempt <= 3; attempt++) {
    signal?.throwIfAborted();
    const messages = [
      { role: "system", content: 'Implement all assigned ES modules as <id>.mjs. Each JSON field contains the complete executable JavaScript source of its module. For example {"arithmetic":"export function double(n) { return n * 2; }"}. Return all the real modules with their full function bodies.' },
      { role: "user", content: assignment + feedback },
    ];
    const budget = await outputBudget(worker, messages, limit, signal);
    if (budget < 1) { result.reason = "project prompt exceeds solo context"; break; }
    result.generatedCalls++;
    const reply = await worker.generate({ messages, responseSchema, signal, maxTokens: budget,
      thinking: Math.min(512, Math.floor(budget / 4)), seed: 52440 + attempt, timeoutMs: 360000 });
    const receipt = { attempt, finish: reply.finish, usage: reply.usage, maxTokens: budget };
    result.attempts.push(receipt);
    let sources;
    if (reply.finish === "stop") {
      try { sources = JSON.parse(reply.content); } catch { /* Incomplete structured handoff. */ }
    }
    if (!sources || typeof sources !== "object" || Array.isArray(sources) || Object.keys(sources).length !== ids.length ||
        !ids.every(id => Object.hasOwn(sources, id) && typeof sources[id] === "string" && sources[id].trim())) {
      receipt.issue = reply.finish === "length" ? "output-limit" : "invalid-handoff";
      result.reason = receipt.issue;
      if (reply.finish === "length") limit = Math.min(65536, limit * 2);
      feedback += "\nThe last response did not supply all files. Return a complete, concise source string for each field.";
      continue;
    }
    const files = path.join(dir, "solo-draft-" + attempt);
    fs.mkdirSync(files);
    for (const id of ids) fs.writeFileSync(path.join(files, id + ".mjs"), sources[id]);
    result.files = files;
    const output = path.join(dir, "solo-check-" + attempt);
    const check = await reconcileSwarmCandidates({ file, baseDir: files, output, signal, verifier });
    receipt.verification = path.join(output, "result.json");
    if (check.candidate) {
      result.status = "verified";
      result.files = check.candidate;
      delete result.reason;
      return;
    }
    const failures = [];
    for (const m of plan.modules) {
      const { check: owner, handoff } = check.checks.base.owners[m.id];
      if (!owner.pass && m.check !== plan.finalCheck)
        failures.push({ file: m.id, test: m.check.slice(0, 6000), status: owner.status, detail: owner.detail?.slice(0, 1600) });
      if (handoff && !handoff.pass)
        failures.push({ file: m.id, example: m.handoffExample, status: handoff.status, detail: handoff.detail?.slice(0, 1600) });
    }
    result.reason = failures.length ? "owner verification failed" : "release verification failed";
    if (!failures.length) break;
    feedback = "\nRevise your previous project using these public failures.\n" + JSON.stringify({ sources, failures });
  }
  result.status = "held";
}

async function replayProbe(plan, files, owner, test, verifier, signal) {
  const module = plan.modules.find(m => m.id === owner);
  const byId = new Map(plan.modules.map(m => [m.id, m]));
  const sources = swarmDependencies(module, byId, id => files.get(id));
  sources.set(owner, files.get(owner));
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-pair-review-"));
  try {
    const check = await checkSources(sources, test, verifier, scratch, signal);
    if (!["pass", "fail", "timeout", "output-limit"].includes(check.status))
      throw Error("peer reproduction verification " + check.status + ": " + check.detail);
    return check;
  } finally { fs.rmSync(scratch, {recursive:true, force:true}); }
}

async function requestPeerReview({ plan, teamDir, soloDir, checks, worker, maxTokens, signal, verifier }) {
  const team = readSwarmCandidate(teamDir, plan.modules), solo = readSwarmCandidate(soloDir, plan.modules);
  const project = files => Object.fromEntries([...files].map(([id, bytes]) => [id, bytes.toString("utf8")]));
  const ids = plan.modules.map(m => m.id);
  const dependencies = new Set(plan.modules.flatMap(m => m.deps));
  const failedOwners = side => ids.filter(id => {
    const owner = side.owners[id];
    return !owner.check.pass || owner.handoff?.pass === false;
  });
  const failures = failedOwners(checks.base);
  const startingPoints = failures.length ? failures : ids.filter(id => !dependencies.has(id));
  const gates = side => ({ failedOwners: failedOwners(side), integration: side.release?.status, acceptance: side.acceptance?.status });
  const messages = [
    { role: "system", content: reuseGuidance("review") + "Trace the public behavior that can fail across these implementations. If individual checks pass, exercise an end-to-end interaction through the indicated entry points. Use only stated APIs and outcomes. Select an entry module for an executable Node ES module test, and separately select the team owner responsible. Import the entry by its relative .mjs filename. Supply input setup, await asynchronous results, and assert the expected observable output with node:assert/strict. Do not infer private fields, counters or timing guarantees. Write one short test and one sentence each for the expected result and correction. The verifier will run the test against both projects." },
    { role: "user", content: JSON.stringify({ assignment: publicAssignment(plan), startingPoints,
      gates: {team:gates(checks.base), solo:gates(checks.peer)}, team: project(team), solo: project(solo) }) },
  ];
  const responseSchema = { name: "peer_review", strict: true, schema: { type: "object", additionalProperties: false,
    required: ["entry", "owner", "test", "expected", "correction"], properties: {
      entry: { type: "string", enum: ids }, owner: { type: "string", enum: ids }, test: { type: "string", description: "Complete executable regression test source" },
      expected: { type: "string" }, correction: { type: "string" },
    } } };
  const review = { generatedCalls: 0, attempts: [] };
  for (let attempt = 1; attempt <= 2; attempt++) {
    responseSchema.schema.properties.entry.enum = attempt === 1 ? startingPoints : ids;
    const budget = await outputBudget(worker, messages, Math.min(maxTokens, attempt * 4096), signal);
    if (budget < 1) { review.issue = "review exceeds context"; break; }
    const reply = await worker.generate({ messages, responseSchema, signal, maxTokens: budget,
      thinking: Math.min(512, Math.floor(budget / 4)), seed: 52450 + attempt, timeoutMs: 360000 });
    review.generatedCalls++;
    const receipt = { finish: reply.finish, usage: reply.usage };
    review.attempts.push(receipt);
    let note;
    if (reply.finish === "stop") {
      try { note = JSON.parse(reply.content); } catch { /* Ask for a complete review on retry. */ }
    }
    const valid = ids.includes(note?.owner) && responseSchema.schema.properties.entry.enum.includes(note.entry) &&
      ["test", "expected", "correction"].every(k => typeof note[k] === "string" && note[k].trim() && note[k].isWellFormed()) &&
      Buffer.byteLength(note.test) <= 10000;
    let feedback = "Return every requested field, including a complete executable test.";
    if (note) receipt.proposal = note;
    if (valid) {
      receipt.team = await replayProbe(plan, team, note.entry, note.test, verifier, signal);
      if (receipt.team.status === "fail" && /ERR_ASSERTION/.test(receipt.team.detail)) {
        receipt.solo = await replayProbe(plan, solo, note.entry, note.test, verifier, signal);
        // Keep the executed test intact. Only explanatory prose and diagnostics can be shortened.
        const excerpt = (text, bytes) => Buffer.from(text).subarray(0, bytes).toString("utf8");
        const direction = [excerpt(note.expected, 1000), excerpt(note.correction, 2200), "Executed public reproduction:", note.test,
          "Team assertion output:", excerpt(receipt.team.detail, 1800), "Solo replay status: " + receipt.solo.status].join("\n");
        return { ...review, entry: note.entry, owner: note.owner, review: direction };
      }
      feedback = "The proposed test produced no failing assertion on the team. Use the public contract to construct a discriminating assertion. Previous proposal and its actual result: " +
        JSON.stringify({owner:note.owner, test:note.test, status:receipt.team.status, detail:receipt.team.detail?.slice(0,1200)});
    } else {
      receipt.issue = reply.finish === "length" ? "output-limit" : "invalid review fields";
      feedback += " Use an allowed entry and owner ID. Keep the executable test under 10000 UTF-8 bytes.";
    }
    messages.push({ role: "user", content: feedback });
  }
  review.issue ??= "no reproducible peer assertion";
  return review;
}

export async function runSwarmPair({ file, root, jobId = "pair-" + randomUUID(), slots = 4, maxTokens = 8192,
  endpoint = "http://127.0.0.1:8080", acceptanceFile, signal, worker, verifier }) {
  if (typeof jobId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(jobId)) throw Error("invalid pair job id");
  if (!Number.isSafeInteger(slots) || slots < 2) throw Error("pair requires at least two slots");
  if (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 65536) throw Error("initial output limit must be 1..65536");
  const plan = readSwarmPlan(file);
  // Snapshot the private check before dispatch. Both writers receive only
  // the assignment, and the handoff grades both candidates against this copy.
  const acceptanceTest = readSwarmAcceptanceTest(acceptanceFile) ?? plan.acceptance;
  const client = worker ?? await localSwarmWorker(endpoint, signal);
  const width = Math.min(slots, client.slots, plan.modules.length + 1);
  if (width < 2) throw Error("pair requires at least two server slots");
  const home = path.resolve(root, "pairs"), dir = path.join(home, jobId);
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(dir);
  const planFile = snapshotPlan(plan, dir);
  if (acceptanceTest !== undefined) fs.writeFileSync(path.join(dir, "acceptance.test.mjs"), acceptanceTest);
  const state = path.join(dir, "result.json"), start = Date.now();
  const result = { jobId, model: client.model, status: "running", phase: "building", candidate: null,
    team: { slots: width - 1, status: "running" }, solo: { slots: 1, status: "running", generatedCalls: 0, attempts: [] } };
  save(state, result);
  async function team(jobId, options) {
    const jobDir = path.join(dir, "swarm", jobId);
    const job = await runFactorySwarm({ file: planFile, root: dir, jobId, slots: width - 1,
      maxTokens, signal, worker: client, verifier, ...options });
    return { status: job.status, generatedCalls: job.generatedCalls, receipt: path.join(jobDir, "result.json"), reason: job.reason,
      files: Object.keys(job.owners).length === plan.modules.length ? jobDir : null };
  }
  async function arm(name, run) {
    try { Object.assign(result[name], await run()); }
    catch (error) { result[name].status = "error"; result[name].reason = error.message; }
    result[name].elapsedMs = Date.now() - start;
    save(state, result);
  }
  try {
    const arms = await Promise.allSettled([
      arm("team", () => team("team")),
      arm("solo", () => buildSolo({ plan, file: planFile, dir, worker: client, maxTokens, signal, verifier, result: result.solo })),
    ]);
    for (const outcome of arms) if (outcome.status === "rejected") throw outcome.reason;
    signal?.throwIfAborted();
    const base = result.team.files ? "team" : "solo";
    const baseDir = result[base].files;
    if (!baseDir) {
      result.status = "held";
      result.reason = "neither build supplied a complete project";
    } else {
      result.phase = "handoff";
      save(state, result);
      const peerDir = base === "team" ? result.solo.files : undefined;
      async function select(preferredDir, stage) {
        const output = path.join(dir, stage);
        const chosen = await reconcileSwarmCandidates({ file: planFile, baseDir: preferredDir, peerDir, output, signal, verifier, acceptanceTest });
        result.status = chosen.status;
        result.candidate = chosen.candidate;
        result.handoff = { preferred: base, strategy: chosen.strategy, adopted: chosen.adopted, receipt: path.join(output, "result.json") };
        return chosen.checks;
      }
      const checks = await select(baseDir, "handoff");
      if (!result.candidate && peerDir) {
        result.initialHandoff = result.handoff;
        result.phase = "review";
        result.status = "running";
        save(state, result);
        result.review = await requestPeerReview({ plan, teamDir: baseDir, soloDir: peerDir, checks, worker: client, maxTokens, signal, verifier });
        if (result.review.owner) {
          const reviewFile = path.join(dir, "peer-review.txt");
          writeTextAtomic(reviewFile, result.review.review);
          result.phase = "repair";
          save(state, result);
          result.repair = await team("repair", { reuseFrom: "team", reviewOwner: result.review.owner, reviewFile });
          if (result.repair.files) {
            const files = readSwarmCandidate(result.repair.files, plan.modules);
            result.review.repairedTeam = await replayProbe(plan, files, result.review.entry,
              result.review.attempts.at(-1).proposal.test, verifier, signal);
            await select(result.repair.files, "reviewed-handoff");
          }
        }
      }
      if (!result.candidate) {
        result.status = "held";
        result.reason = "no combination passed verification";
      }
    }
    return result;
  } catch (error) {
    result.status = signal?.aborted ? "interrupted" : "error";
    result.reason = error.message;
    throw error;
  } finally {
    result.phase = "finished";
    result.elapsedMs = Date.now() - start;
    save(state, result);
  }
}
