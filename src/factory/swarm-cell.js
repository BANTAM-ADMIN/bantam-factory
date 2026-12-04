import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { parse } from "acorn";
import { simple as walk } from "acorn-walk";
import { writeTextAtomic } from "../atomic-file.js";
import { MODEL_PROFILES } from "../profiles.js";
import { parseTestFailures } from "../logic/test-focus.js";
import { FactoryStore } from "./store.js";
import { runFactoryVerifier } from "./coding-cell.js";
import { loopbackEndpoint } from "./worker-onboarding.js";

const identifier = /^[a-z][a-z0-9-]*$/;
const jobIdentifier = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const hash = (value) => createHash("sha256").update(value).digest("hex");
const save = (file, value) => writeTextAtomic(file, JSON.stringify(value, null, 2) + "\n");
const load = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const version = "swarm-es-module-v1";
const system =
  "Implement one assigned JavaScript ES module. Return a JSON object with one source string containing the complete runnable code. Start directly with code. Omit Markdown, introductions and explanatory comments.";

function readPlan(file) {
  return normalizePlan(load(file), name => {
    if (typeof name !== "string" || !name.trim()) throw Error("each module and the final release need a Node test file");
    return fs.readFileSync(path.resolve(path.dirname(file), name), "utf8");
  });
}

// Examples are public plan data. Parse them here and execute only inside the
// Factory verifier with the owner's candidate and its actual dependencies.
function validateHandoffExample(id, example) {
  if (typeof example !== "string" || !example.trim() || example.length > 4096)
    throw Error("handoffExample for " + id + " must be a JavaScript test body of at most 4096 characters");
  let syntax;
  try {
    syntax = parse("async function example(api, assert) {\n" + example + "\n}", { ecmaVersion: "latest" });
  } catch (error) {
    throw Error("invalid handoffExample for " + id + ": " + error.message);
  }
  let usesApi = false, checksResult = false;
  walk(syntax.body[0].body, {
    Identifier(node) { if (node.name === "api") usesApi = true; },
    CallExpression({callee}) {
      const direct = callee.type === "Identifier" && callee.name === "assert";
      const method = callee.type === "MemberExpression" && callee.object.name === "assert";
      if (direct || method) checksResult = true;
    },
  });
  if (syntax.body.length !== 1 || !usesApi || !checksResult)
    throw Error("handoffExample for " + id + " must exercise api and assert an observable result");
}

function handoffTest(id, example) {
  return [
    'import assert from "node:assert/strict";',
    'import test from "node:test";',
    'import { resolve } from "node:path";',
    'import { pathToFileURL } from "node:url";',
    'test("public handoff for ' + id + '", async () => {',
    'const api = await import(pathToFileURL(resolve(' + JSON.stringify(id + ".mjs") + ')));',
    example,
    '});',
  ].join("\n");
}

function normalizePlan(plan, readCheck) {
  if (plan?.schema !== 1 || !Array.isArray(plan.modules) || !plan.modules.length)
    throw Error("swarm plan requires schema 1 and a nonempty modules array");
  if (plan.requirements !== undefined && (typeof plan.requirements !== "string" || !plan.requirements.trim()))
    throw Error("requirements must contain the original public task");
  if (plan.sharedExample !== undefined && (typeof plan.sharedExample !== "string" || !plan.sharedExample.trim()))
    throw Error("sharedExample must describe an observable interaction across modules");
  const modules = plan.modules.map((m) => {
    if (
      !m ||
      typeof m.id !== "string" ||
      !identifier.test(m.id) ||
      m.id === "release" ||
      typeof m.brief !== "string" ||
      !m.brief.trim()
    )
      throw Error("each module needs a unique lowercase id and a brief; release is reserved");
    const handoff = m.handoff;
    if (handoff !== undefined && (typeof handoff !== "string" || !handoff.trim()))
      throw Error("handoff must describe the public interface of " + m.id);
    if (m.handoffExample !== undefined) validateHandoffExample(m.id, m.handoffExample);
    const deps = m.dependsOn ?? [];
    if (
      !Array.isArray(deps) ||
      deps.some((id) => typeof id !== "string") ||
      new Set(deps).size !== deps.length
    )
      throw Error("invalid dependencies for " + m.id);
    return { id: m.id, brief: m.brief, deps, check: readCheck(m.test), handoff,
      ...(m.handoffExample === undefined ? {} : { handoffExample: m.handoffExample }),
      ...(plan.requirements ? { requirements: plan.requirements } : {}),
      ...(plan.sharedExample ? { sharedExample: plan.sharedExample } : {}) };
  });
  const byId = new Map(modules.map((m) => [m.id, m]));
  if (byId.size !== modules.length) throw Error("duplicate module id");
  const visited = new Set(),
    active = new Set();
  function visit(m) {
    if (active.has(m.id)) throw Error("dependency cycle at " + m.id);
    if (visited.has(m.id)) return;
    active.add(m.id);
    for (const id of m.deps) {
      if (!byId.has(id)) throw Error("unknown dependency " + id + " for " + m.id);
      visit(byId.get(id));
    }
    active.delete(m.id);
    visited.add(m.id);
  }
  modules.forEach(visit);
  return { modules, finalCheck: readCheck(plan.releaseTest) };
}

async function requestJson(url, signal, body) {
  const options = body
    ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
    : {};
  const timeout = AbortSignal.timeout(body ? 180000 : 8000);
  const res = await fetch(url, { ...options, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!res.ok) throw Error("llama.cpp HTTP " + res.status + " " + (await res.text()).slice(0, 500));
  return res.json();
}

export async function localSwarmWorker(endpoint, signal) {
  const base = loopbackEndpoint(endpoint);
  const [models, slots] = await Promise.all([
    requestJson(base + "/v1/models", signal),
    requestJson(base + "/slots", signal),
  ]);
  if (!Array.isArray(slots) || !slots.length || !models.data?.[0]?.id)
    throw Error("local server has no model or slots");
  const model = models.data[0].id;
  const qwen4 = MODEL_PROFILES.qwen4.match(model);
  return {
    model,
    reasoningEffort: qwen4 ? "high" : "server-default",
    slots: slots.length,
    supportsRepairEdits: qwen4,
    async generate({ messages, maxTokens, thinking, seed, signal, responseSchema }) {
      const response = await requestJson(base + "/v1/chat/completions", signal, {
        model,
        messages,
        max_tokens: maxTokens,
        reasoning_budget_tokens: thinking,
        ...(qwen4 ? { reasoning_effort: "high" } : {}),
        temperature: 0.35,
        top_p: 0.95,
        top_k: 20,
        min_p: 0,
        seed,
        response_format: {
          type: "json_schema",
          json_schema: responseSchema ?? {
            name: "module_source",
            strict: true,
            schema: {
              type: "object",
              required: ["source"],
              additionalProperties: false,
              properties: { source: { type: "string" } },
            },
          },
        },
      });
      const choice = response.choices?.[0];
      return {
        finish: choice?.finish_reason ?? null,
        content: choice?.message?.content ?? "",
        usage: response.usage,
      };
    },
  };
}

// A proposal declares interfaces. Test files and release authority belong to the operator.
export async function proposeSwarmPlan({ task, sharedExample = null, referenceModule = null,
  endpoint = "http://127.0.0.1:8080", signal, worker, verifier = runFactoryVerifier }) {
  if (typeof task !== "string" || !task.trim()) throw Error("supply a task for the swarm planner");
  if (sharedExample !== null && (typeof sharedExample !== "string" || !sharedExample.trim()))
    throw Error("shared example must describe an observable result");
  let reference = null;
  if (referenceModule !== null) {
    if (typeof referenceModule !== "string" || !/^[a-z][a-z0-9-]*\.mjs$/.test(path.basename(referenceModule)))
      throw Error("--reference-module must name a known-good standalone .mjs module");
    reference = { id: path.basename(referenceModule, ".mjs"), source: fs.readFileSync(referenceModule, "utf8") };
  }
  const client = worker ?? await localSwarmWorker(endpoint, signal);
  const string = { type: "string" };
  const moduleSchema = {
    type: "object", additionalProperties: false, required: ["id", "brief", "handoff", "dependsOn", "handoffExample"],
    properties: { id: string, brief: string, handoff: string, handoffExample: string, dependsOn: { type: "array", items: string } },
  };
  const responseSchema = { name: "swarm_plan", strict: true, schema: {
    type: "object", additionalProperties: false, required: ["sharedExample", "modules"],
    properties: { sharedExample: { type: "object", additionalProperties: false,
      required: ["input", "operation", "expected"], properties: { input: string, operation: string, expected: string } }, modules: { type: "array", items: moduleSchema, minItems: 1, maxItems: 16 } },
  } };
  const messages = [
    { role: "system", content: [
      "Plan a small JavaScript ES module job. Use the fewest independently testable owners; keep tightly coupled state together. Give each a unique lowercase identifier (letters, digits or hyphens, starting with a letter; release is reserved), one responsibility, and its exact exported JavaScript call signatures in handoff. Use the public specification for value types.",
      "For shared state, name the owner of each required transition, including failure, retry and out-of-order completion where applicable. When work can outlive the current value for a key, carry the original request object or its completion callback through each interface. Specify separately who delivers the result to the original caller and who may change the currently stored value.",
      "Write handoffExample as a short executable JavaScript test body. The api binding is this module’s actual ES module namespace; assert is node:assert/strict. Exercise the exports, await asynchronous results, and assert an observable value. Trace each callback argument to its input or captured value and check the callback payload in order. If instances must be independent, interleave two of them in the owning example.",
      "Use real dependencies through exported methods. dependsOn lists only module ids directly imported, with no cycles. Give one concrete input, sequence and expected output shared by every owner. Preserve all required behavior and keep independent acceptance tests outside the plan.",
    ].join(" ") },
    { role: "user", content: task + (sharedExample === null ? "" : "\nOperator example: " + sharedExample) },
  ];
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await client.generate({ messages, maxTokens: 4096, thinking: 1536, seed: 37 + attempt, signal, responseSchema });
    let plan;
    try {
      if (reply.finish !== "stop") throw Error("swarm planner returned an incomplete proposal");
      plan = assembleProposal(task, JSON.parse(reply.content), sharedExample);
    } catch (error) {
      if (attempt === 1) throw error;
      messages.push({ role: "user", content: "Regenerate the complete proposal. Validation failed: " + error.message.slice(0, 240) });
      continue;
    }
    if (!reference) return plan;
    const m = plan.modules.find(item => item.id === reference.id);
    if (!m) {
      const reason = "The plan must include the public reference module " + reference.id + ".mjs.";
      if (attempt === 1) throw Error(reason);
      messages.push({ role: "user", content: reason + " Regenerate the complete proposal." });
      continue;
    }
    const checkExample = async example => {
      const result = await checkSources(new Map([[m.id, reference.source]]), handoffTest(m.id, example),
        verifier, os.tmpdir(), signal);
      if (!result.pass && result.status !== "fail") throw Error("Reference example check could not complete: " + result.status);
      return result;
    };
    const check = await checkExample(m.handoffExample);
    if (check.pass) return plan;
    const failure = parseTestFailures(check.detail ?? "")[0];
    const observation = failure ? [failure.message, failure.expected && "expected: " + failure.expected,
      failure.actual && "actual: " + failure.actual, ...(failure.diff ?? []).slice(0, 5)].filter(Boolean).join(" ").slice(0, 500) : "";
    const repair = await client.generate({
      messages: [
        { role: "system", content: "Fix one JavaScript usage example that failed on an independently tested reference implementation. Return only a replacement handoffExample body. api is the module namespace and assert is node:assert/strict; both are already bound. Use api.exportName and assert a public result. Trace the operations in order; wait for queued work before observing it. Keep the existing public requirements and interface." },
        { role: "user", content: JSON.stringify({ task, interface: m.handoff, sharedExample: plan.sharedExample,
          failedExample: m.handoffExample, observedFailure: observation }) },
      ],
      maxTokens: 2048, thinking: 512, seed: 39, signal,
      responseSchema: { name: "handoff_example", strict: true, schema: { type: "object", additionalProperties: false,
        required: ["handoffExample"], properties: { handoffExample: string } } },
    });
    if (repair.finish !== "stop") throw Error("incomplete reference example repair for " + m.id);
    const corrected = JSON.parse(repair.content)?.handoffExample;
    validateHandoffExample(m.id, corrected);
    if (!(await checkExample(corrected)).pass)
      throw Error("The corrected public example for " + m.id + ".mjs still failed on the supplied reference.");
    m.handoffExample = corrected;
    return plan;
  }
}

function assembleProposal(task, proposal, sharedExample) {
  const example = proposal?.sharedExample;
  if (!Array.isArray(proposal?.modules) || proposal.modules.length > 16
      || ![example?.input, example?.operation, example?.expected].every(value => typeof value === "string" && value.trim()))
    throw Error("swarm planner returned an invalid proposal");
  const validText = value => typeof value === "string" && value.isWellFormed();
  if (sharedExample === null && ![example.input, example.operation, example.expected].every(validText))
    throw Error("the shared example contains an unpaired Unicode surrogate; use complete characters or a plain-text description");
  const plan = { schema: 1, requirements: task,
    sharedExample: sharedExample ?? [example.input, example.operation, "Expected: " + example.expected].join("\n"),
    modules: proposal.modules.map(({ id, brief, handoff, dependsOn, handoffExample }) => {
      if (!validText(brief) || !brief.trim() || !validText(handoff) || !handoff.trim() || !Array.isArray(dependsOn))
        throw Error("swarm planner omitted a public interface or dependency list");
      if (!validText(handoffExample)) throw Error("swarm planner omitted an executable handoffExample for " + id);
      return { id, brief: brief + "\nPublic interface: " + handoff, handoff, handoffExample, dependsOn, test: id + ".check.mjs" };
    }), releaseTest: "release.check.mjs" };
  normalizePlan(plan, name => name);
  return plan;
}

function decode(reply) {
  if (reply.finish === "length") return { issue: "output-limit" };
  if (reply.finish !== "stop") return { issue: "invalid-handoff" };
  let object;
  try {
    object = JSON.parse(reply.content);
  } catch {
    return { issue: "invalid-handoff" };
  }
  if (
    !object ||
    typeof object.source !== "string" ||
    !object.source.trim() ||
    Object.keys(object).length !== 1
  )
    return { issue: "invalid-handoff" };
  return { source: object.source };
}

const repairSchema = { name: "module_repair", strict: true, schema: {
  type: "object", additionalProperties: false, required: ["diagnosis", "edits"],
  properties: {
    diagnosis: { type: "string" },
    edits: { type: "array", minItems: 1, maxItems: 6, items: {
      type: "object", additionalProperties: false, required: ["before", "after"],
      properties: { before: { type: "string" }, after: { type: "string" } },
    } },
  },
} };

function applyRepairEdits(source, reply) {
  if (reply.finish !== "stop") return { issue: "incomplete-repair" };
  let patch;
  try { patch = JSON.parse(reply.content); } catch { return { issue: "invalid-repair" }; }
  if (!Array.isArray(patch?.edits) || !patch.edits.length || patch.edits.length > 6)
    return { issue: "invalid-repair" };
  const edits = [];
  for (const edit of patch.edits) {
    if (typeof edit?.before !== "string" || !edit.before || typeof edit.after !== "string")
      return { issue: "invalid-repair" };
    const start = source.indexOf(edit.before);
    if (start < 0 || source.lastIndexOf(edit.before) !== start) return { issue: "unmatched-repair" };
    edits.push({ start, end: start + edit.before.length, after: edit.after });
  }
  edits.sort((a, b) => b.start - a.start);
  let end = source.length;
  let revised = source;
  for (const edit of edits) {
    if (edit.end > end) return { issue: "overlapping-repair" };
    revised = revised.slice(0, edit.start) + edit.after + revised.slice(edit.end);
    end = edit.start;
  }
  return revised === source ? { issue: "unchanged-repair" } : { source: revised };
}

function diagnosis(detail, sources) {
  // Account for each named public failure before allocating space to one stack.
  // A later assertion can otherwise crowd earlier timeouts out of the retry.
  const failures = parseTestFailures(detail);
  const named = failures.filter((failure) => !failure.name.startsWith("/"));
  if (named.length) {
    const visible = named.slice(0, 8);
    const summary = visible
      .map((failure) => {
        const message =
          failure.message && failure.message !== "test failed" ? " — " + failure.message.slice(0, 140) : "";
        return "- " + failure.name.slice(0, 140) + message;
      })
      .join("\n");
    const extra =
      named.length > visible.length ? "\nAdditional failed checks: " + (named.length - visible.length) : "";
    const excerpt = named
      .find((failure) => failure.diff?.length)
      ?.diff?.slice(0, 8)
      .join("\n");
    const frames = new Set();
    for (const match of detail.matchAll(/^[ \t]+.*\/work\/([a-z][a-z0-9-]*)\.mjs:(\d+):(\d+)/gm)) {
      const [, id, line, column] = match;
      const sourceLine = sources.get(id)?.split("\n")[Number(line) - 1];
      if (sourceLine) frames.add(id + ".mjs:" + line + ":" + column + "  " + sourceLine.trim().slice(0, 180));
      if (frames.size === 3) break;
    }
    const passing = [...detail.matchAll(/^ok \d+ - ([^\n]+)/gm)]
      .map(match => match[1].trim())
      .filter(name => !name.startsWith("/") && !/ # (?:SKIP|TODO)\b/i.test(name))
      .slice(0, 6).map(name => name.slice(0, 140));
    const retained = passing.length ? "Already passing on this candidate; preserve: " + passing.join(" | ") : "";
    return [summary + extra, excerpt, ...frames, retained].filter(Boolean).join("\n").slice(0, 3200);
  }
  const lines = detail.split("\n");
  // Node often prints assertion details or custom checker output before its TAP
  // "not ok" line. Keep the preceding diagnostic when assembling a repair prompt.
  const error = lines.findIndex((line) =>
    /AssertionError|SyntaxError|ReferenceError|TypeError|ERR_MODULE/.test(line),
  );
  const tap = lines.findIndex((line) => /not ok /.test(line));
  const first = Math.max(0, error >= 0 ? error - 2 : tap - 10);
  return lines
    .slice(first, first + 24)
    .join("\n")
    .slice(0, 1800);
}

function promptFor(m, byId, feedback) {
  const parts = ["Assigned file: " + m.id + ".mjs", m.brief];
  if (m.requirements) parts.push("Original public requirements (implement the parts owned by this file):\n" + m.requirements);
  if (m.sharedExample) parts.push("Shared integration example (use the public requirements to resolve any discrepancy):\n" + m.sharedExample);
  if (m.handoffExample) {
    if (m.handoff && !m.brief.includes(m.handoff))
      parts.push("Your exported interface in " + m.id + ".mjs:\n" + m.handoff);
    parts.push("Executable public example for your module (api is its exports):\n" + m.handoffExample);
  }
  for (const id of m.deps) {
    const dependency = byId.get(id);
    parts.push("Approved sibling ./" + id + ".mjs\n" + (dependency.handoff ?? dependency.brief));
    if (dependency.handoffExample)
      parts.push("Verified public example for " + id + " (api is that sibling’s exports):\n" + dependency.handoffExample);
  }
  if (feedback?.issue === "changed-assignment")
    parts.push("Revise your earlier implementation against the current assignment and sibling interfaces. Return the complete file.",
      "Previous implementation of your file:\n" + feedback.source);
  if (feedback?.issue === "output-limit")
    parts.push(
      "Your response stopped at its output limit. Return a complete concise implementation from the contract.",
    );
  if (feedback?.issue === "invalid-handoff")
    parts.push(
      "The previous response was not a complete source handoff. Return one JSON object with a source string.",
    );
  if (feedback?.issue === "test-failed")
    parts.push(
      (feedback.handoff ? "Your executable handoff failed:\n" : "The module failed its public check:\n") + feedback.detail,
      ...(feedback.publicCheck ? ["Public test source for this failure:\n" + feedback.publicCheck] : []),
      "Trace the failing fixture through your previous source. Find where an observable value, identity, or callback is lost, and fix that implementation.",
      "Previous complete candidate:\n" + feedback.source,
    );
  return [
    { role: "system", content: system },
    { role: "user", content: parts.join("\n\n") },
  ];
}

async function checkSources(sources, check, verifier, scratch, signal) {
  const dir = fs.mkdtempSync(path.join(scratch, "check-"));
  try {
    const work = path.join(dir, "work");
    fs.mkdirSync(work);
    for (const [id, source] of sources) fs.writeFileSync(path.join(work, id + ".mjs"), source);
    // Keep the checker outside the candidate. The Factory verifier mounts this one operand read-only.
    const test = path.join(dir, "check.test.mjs");
    fs.writeFileSync(test, check);
    const quoted = "'" + test.replaceAll("'", "'\\''") + "'";
    return await verifier(work, "node --test " + quoted, 30000, {
      signal,
      shellSandbox: "docker",
      shellNetwork: false,
      readOnlyHostFiles: [test],
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function runFactorySwarm({
  file,
  root,
  endpoint = "http://127.0.0.1:8080",
  jobId = "swarm-" + randomUUID(),
  reuseFrom,
  slots,
  maxTokens = 1200,
  signal,
  worker,
  verifier = runFactoryVerifier,
}) {
  const plan = readPlan(file);
  if (
    typeof jobId !== "string" ||
    !jobIdentifier.test(jobId) ||
    (reuseFrom !== undefined &&
      (typeof reuseFrom !== "string" || !jobIdentifier.test(reuseFrom) || reuseFrom === jobId))
  )
    throw Error("invalid swarm job or reuse id");
  if (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 65536)
    throw Error("initial output limit must be 1..65536");
  if (slots !== undefined && (!Number.isSafeInteger(slots) || slots < 1))
    throw Error("slots must be a positive integer");
  const client = worker ?? (await localSwarmWorker(endpoint, signal));
  const width = Math.min(slots ?? client.slots, client.slots, plan.modules.length);
  const home = path.resolve(root, "swarm"),
    dir = path.join(home, jobId);
  if (reuseFrom && !fs.existsSync(path.join(home, reuseFrom, "owners")))
    throw Error("swarm reuse job not found: " + reuseFrom);
  fs.mkdirSync(home, { recursive: true });
  const store = new FactoryStore(root);
  if (store.list().includes(jobId)) throw Error("Factory job already exists: " + jobId);
  fs.mkdirSync(dir); // Exclusive reservation: simultaneous callers cannot share output files.
  for (const sub of ["owners", "attempts", "repairs"]) fs.mkdirSync(path.join(dir, sub));
  const revision = "tree:" + hash(JSON.stringify(plan)),
    routeRef = "route:swarm:sha256:" + hash(revision);
  const writer = store.create({ jobId, routeRef, initialProductRevision: revision });
  const byId = new Map(plan.modules.map((m) => [m.id, m]));
  const stations = [...byId.keys(), "release"].map((id) => ({
    id,
    stationRef: "station:" + id + "@1:sha256:" + hash(version + id),
    title: id === "release" ? "Integration verification" : id + ".mjs",
    workerKind: id === "release" ? "tool" : "model",
    capabilities: [],
    authority: ["workspace.read"],
  }));
  const stationById = new Map(stations.map((s) => [s.id, s]));
  const edges = plan.modules.flatMap((m) => [
    ...m.deps.map((from) => ({ from, to: m.id })),
    { from: m.id, to: "release" },
  ]);
  writer.append("route.validated", { routeRef });
  writer.append("route.plan", { routeRef, taskFamily: "swarm-es-modules", stations, edges });
  const artifacts = new Map(),
    held = new Map();
  const result = {
    jobId,
    model: client.model,
    reasoningEffort: client.reasoningEffort ?? null,
    slots: width,
    status: "running",
    generatedCalls: 0,
    reused: [],
    owners: {},
    candidate: null,
  };
  const stateFile = path.join(dir, "result.json");
  save(stateFile, result);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-swarm-"));
  function start(id, number) {
    const s = stationById.get(id),
      a = id + "-" + number;
    writer.append("station.started", {
      stationAttempt: a,
      routeStationId: id,
      stationRef: s.stationRef,
      inputProductRevision: revision,
      stationTitle: s.title,
      workerKind: s.workerKind,
      standardWork: null,
    });
    return a;
  }
  function fail(attempt, receipt, status = "fail") {
    writer.append("station.failed", {
      stationAttempt: attempt,
      status,
      evidenceRefs: [store.putEvidence(receipt)],
    });
  }
  function release(attempt, product, receipt) {
    const artifactRef = store.putEvidence(product),
      output = "tree:" + hash(JSON.stringify(product));
    // A reused content-addressed path must still resolve to its recorded bytes.
    try {
      store.getEvidence(artifactRef);
    } catch (error) {
      fail(attempt, { error: error.message, artifactRef }, "infrastructure");
      throw error;
    }
    writer.append("station.completed", {
      stationAttempt: attempt,
      inputProductRevision: revision,
      outputProductRevision: output,
      artifactRefs: [artifactRef],
    });
    const evidence = store.putEvidence(receipt);
    writer.append("gauge.result", {
      stationAttempt: attempt,
      gaugeRef: "gauge:swarm-tests",
      status: "pass",
      evidenceRefs: [evidence],
    });
    writer.append("station.released", { stationAttempt: attempt, productRevision: output });
    return { artifactRef, output, evidence };
  }
  function dependencySources(m) {
    const out = new Map();
    function add(id) {
      if (out.has(id)) return;
      byId.get(id).deps.forEach(add);
      out.set(id, artifacts.get(id).source);
    }
    m.deps.forEach(add);
    return out;
  }
  async function runOwner(m) {
    const sources = dependencySources(m);
    // Legacy plans use handoff as a downstream summary. Runnable examples
    // bind the exporting worker to that same interface.
    const { handoff, ...assignment } = m;
    if (m.handoffExample && handoff && !m.brief.includes(handoff)) assignment.handoff = handoff;
    const interfaces = m.deps.map(id => {
      const dependency = byId.get(id);
      const contract = dependency.handoff ?? dependency.brief;
      return dependency.handoffExample ? { contract, example: dependency.handoffExample } : contract;
    });
    const inputs = [version, assignment, [...sources].map(([id, src]) => [id, hash(src)])];
    if (interfaces.length) inputs.push(interfaces);
    const key = hash(JSON.stringify(inputs));
    const assignmentKey = hash(JSON.stringify([version, assignment, interfaces]));
    let cached = null;
    let previousImplementation = null;
    let reuseMode = null;
    if (reuseFrom) {
      const ownerPath = path.join(home, reuseFrom, "owners", m.id + ".json");
      const hasReleasedOwner = fs.existsSync(ownerPath);
      const p = hasReleasedOwner ? ownerPath : path.join(home, reuseFrom, "repairs", m.id + ".json");
      if (fs.existsSync(p)) {
        try {
          const old = load(p);
          const oldProduct = store.getEvidence(old.artifactRef);
          if (oldProduct?.file === m.id + ".mjs" && typeof oldProduct.source === "string"
              && hash(oldProduct.source) === old.sourceHash) {
            if (!hasReleasedOwner) {
              // A held candidate is only a starting point on the same inputs.
              // Replay its current checks to produce fresh diagnostics before repair.
              if (old.key === key) {
                cached = oldProduct.source;
                reuseMode = "failed-public-check";
              }
            } else if (old.key === key || old.assignmentKey === assignmentKey) {
              cached = oldProduct.source;
              reuseMode = old.key === key ? "same-inputs" : "changed-dependency-source";
            } else {
              // A changed contract requires fresh generation. Preserve the owner's
              // exact prior work as repair context, with no earlier approval attached.
              previousImplementation = oldProduct.source;
            }
          }
        } catch (error) {
          result.cacheErrors ??= {};
          result.cacheErrors[m.id] = error.message;
        }
      }
    }
    let feedback = previousImplementation === null ? null : { issue: "changed-assignment", source: previousImplementation };
    for (let attemptNo = cached !== null ? 0 : 1; attemptNo <= 3; attemptNo++) {
      const patchTurn = attemptNo === 3;
      if (patchTurn && !(client.supportsRepairEdits && feedback?.issue === "test-failed")) break;
      const attempt = start(m.id, attemptNo);
      let source = cached;
      const usedCache = attemptNo === 0;
      const record = {
        owner: m.id,
        attempt: attemptNo,
        reusedFrom: usedCache ? reuseFrom : null,
        reuseMode: usedCache ? reuseMode : null,
        dependencies: Object.fromEntries(m.deps.map((id) => [id, result.owners[id].artifactRef])),
      };
      // Keep storage and traveler failures out of the inference/verification retry path.
      let externalOperation = false;
      try {
        if (!usedCache) {
          const limit =
            feedback?.issue === "output-limit" ? Math.min(65536, Math.max(2200, 2 * maxTokens)) : maxTokens;
          const messages = promptFor(m, byId, feedback);
          if (patchTurn) {
            messages[0] = { role: "system", content: "Repair the supplied JavaScript file using exact text edits. Trace the reported failure against the executed fixture. Identify the first incorrect observation and keep each already passing scenario working. Prefer the smallest change that fixes the failure. Return a diagnosis and up to six minimal, non-overlapping edits. Each before string must appear exactly once in the original file. Preserve working behavior." };
            record.repairBaseHash = hash(feedback.source);
          }
          const options = {
            messages,
            ...(patchTurn ? { responseSchema: repairSchema } : {}),
            maxTokens: limit,
            thinking: Math.min(256, Math.floor(maxTokens / 4)),
            seed: parseInt(hash(m.id).slice(0, 7), 16) + attemptNo,
          };
          result.generatedCalls++;
          Object.assign(record, options);
          externalOperation = true;
          const reply = await client.generate({ ...options, signal });
          externalOperation = false;
          Object.assign(record, reply);
          const decoded = patchTurn ? applyRepairEdits(feedback.source, reply) : decode(reply);
          if (decoded.issue) {
            feedback = decoded;
            record.issue = decoded.issue;
            save(path.join(dir, "attempts", attempt + ".json"), record);
            fail(attempt, record);
            continue;
          }
          source = decoded.source;
        }
        sources.set(m.id, source);
        externalOperation = true;
        let check = await checkSources(sources, m.check, verifier, scratch, signal);
        record.check = check;
        if (check.pass && m.handoffExample) {
          check = await checkSources(sources, handoffTest(m.id, m.handoffExample), verifier, scratch, signal);
          record.handoffCheck = check;
        }
        externalOperation = false;
        save(path.join(dir, "attempts", attempt + ".json"), record);
        if (!check.pass) {
          fail(attempt, record, check.status === "infrastructure" ? "infrastructure" : "fail");
          if (!["fail", "timeout", "output-limit"].includes(check.status)) {
            held.set(m.id, check.status);
            return;
          }
          const failedProduct = store.putEvidence({ file: m.id + ".mjs", source });
          save(path.join(dir, "repairs", m.id + ".json"), { key, artifactRef: failedProduct, sourceHash: hash(source) });
          const publicCheck = !record.handoffCheck && m.check !== plan.finalCheck && m.check.length <= 6000
            ? m.check : null;
          feedback = { issue: "test-failed", source, detail: diagnosis(check.detail, sources),
            handoff: Boolean(record.handoffCheck), publicCheck };
          cached = null;
          continue;
        }
        const product = { file: m.id + ".mjs", source };
        const { artifactRef } = release(attempt, product, record);
        const receipt = {
          id: m.id,
          key,
          assignmentKey,
          reuseMode: usedCache ? reuseMode : null,
          sourceHash: hash(source),
          artifactRef,
          attempt: attemptNo,
          reusedFrom: usedCache ? reuseFrom : null,
        };
        save(path.join(dir, "owners", m.id + ".json"), receipt);
        artifacts.set(m.id, product);
        result.owners[m.id] = receipt;
        if (usedCache) result.reused.push(m.id);
        return;
      } catch (error) {
        if (!externalOperation) throw error;
        record.error = error.message;
        save(path.join(dir, "attempts", attempt + ".json"), record);
        fail(attempt, record, signal?.aborted ? "blocked" : "infrastructure");
        held.set(m.id, error.message);
        return;
      } finally {
        save(stateFile, result);
      }
    }
    held.set(m.id, feedback?.issue ?? "failed verification");
  }
  const running = new Map(),
    pending = new Set(byId.keys());
  try {
    while (pending.size || running.size) {
      for (const id of pending) {
        if (running.size >= width || signal?.aborted) break;
        const m = byId.get(id);
        if (!m.deps.every((d) => artifacts.has(d))) continue;
        pending.delete(id);
        running.set(
          id,
          runOwner(m).then(
            () => ({ id }),
            (error) => ({ id, error }),
          ),
        );
      }
      if (!running.size) break;
      // Consume each settlement even when multiple workers finish in the same tick.
      const completed = await Promise.race(running.values());
      running.delete(completed.id);
      if (completed.error) held.set(completed.id, completed.error.message);
    }
    result.held = Object.fromEntries(held);
    result.waiting = [...pending];
    if (signal?.aborted || artifacts.size !== byId.size) {
      throw Error(
        signal?.aborted
          ? "worker run interrupted"
          : "unreleased owners: " + [...held.keys(), ...pending].join(", "),
      );
    }
    const attempt = start("release", 1);
    const all = new Map(plan.modules.map((m) => [m.id, artifacts.get(m.id).source]));
    const check = await checkSources(all, plan.finalCheck, verifier, scratch, signal);
    result.finalVerification = check;
    if (!check.pass) {
      fail(attempt, check);
      const failures = parseTestFailures(check.detail ?? "").map((test) => test.name);
      result.failedReleaseChecks = failures;
      const summary = failures.slice(0, 4).join(" / ");
      const rest = failures.length > 4 ? " (+" + (failures.length - 4) + " more)" : "";
      throw Error("final verification " + check.status + (summary ? " — " + summary + rest : ""));
    }
    const { output, evidence } = release(
      attempt,
      { owners: plan.modules.map((m) => result.owners[m.id].artifactRef) },
      check,
    );
    const candidate = path.join(dir, "candidate"),
      stage = fs.mkdtempSync(path.join(dir, ".candidate-"));
    for (const [id, src] of all) fs.writeFileSync(path.join(stage, id + ".mjs"), src);
    fs.renameSync(stage, candidate);
    writer.append("job.released", { productRevision: output, evidenceRefs: [evidence] });
    result.status = "released";
    result.candidate = candidate;
  } catch (error) {
    await Promise.allSettled(running.values());
    writer.append("job.blocked", { code: "swarm-held", reason: error.message });
    result.status = "held";
    result.reason = error.message;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
    save(stateFile, result);
  }
  return result;
}
