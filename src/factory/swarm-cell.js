import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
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
    const deps = m.dependsOn ?? [];
    if (
      !Array.isArray(deps) ||
      deps.some((id) => typeof id !== "string") ||
      new Set(deps).size !== deps.length
    )
      throw Error("invalid dependencies for " + m.id);
    return { id: m.id, brief: m.brief, deps, check: readCheck(m.test), handoff,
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
export async function proposeSwarmPlan({ task, sharedExample = null, endpoint = "http://127.0.0.1:8080", signal, worker }) {
  if (typeof task !== "string" || !task.trim()) throw Error("supply a task for the swarm planner");
  if (sharedExample !== null && (typeof sharedExample !== "string" || !sharedExample.trim()))
    throw Error("shared example must describe an observable result");
  const client = worker ?? await localSwarmWorker(endpoint, signal);
  const string = { type: "string" };
  const moduleSchema = {
    type: "object", additionalProperties: false, required: ["id", "brief", "handoff", "dependsOn"],
    properties: { id: string, brief: string, handoff: string, dependsOn: { type: "array", items: string } },
  };
  const responseSchema = { name: "swarm_plan", strict: true, schema: {
    type: "object", additionalProperties: false, required: ["sharedExample", "modules"],
    properties: { sharedExample: { type: "object", additionalProperties: false,
      required: ["input", "operation", "expected"], properties: { input: string, operation: string, expected: string } }, modules: { type: "array", items: moduleSchema, minItems: 1, maxItems: 16 } },
  } };
  const messages = [
    { role: "system", content: "Plan a small JavaScript ES module job. Use the fewest independently testable owners. Give each a unique lowercase identifier (letters, digits or hyphens, starting with a letter; release is reserved), exact exported function signatures, and one responsibility. Put the public API for callers in handoff. For shared state, name one owner for each required transition, including what happens on failure, retry, or out-of-order completion when the task specifies those cases. Give that owner the callback or return value it needs to do the work. dependsOn lists only module ids directly imported, with no cycles. Give one concrete input, sequence and expected output shared by every owner. Preserve all required behavior and keep independent acceptance tests outside the plan." },
    { role: "user", content: task + (sharedExample === null ? "" : "\nOperator example: " + sharedExample) },
  ];
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await client.generate({ messages, maxTokens: 4096, thinking: 1536, seed: 37 + attempt, signal, responseSchema });
    try {
      if (reply.finish !== "stop") throw Error("swarm planner returned an incomplete proposal");
      return assembleProposal(task, JSON.parse(reply.content), sharedExample);
    } catch (error) {
      if (attempt === 1) throw error;
      messages.push({ role: "user", content: "Regenerate the complete proposal. Validation failed: " + error.message.slice(0, 240) });
    }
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
    modules: proposal.modules.map(({ id, brief, handoff, dependsOn }) => {
      if (!validText(brief) || !brief.trim() || !validText(handoff) || !handoff.trim() || !Array.isArray(dependsOn))
        throw Error("swarm planner omitted a public interface or dependency list");
      return { id, brief: brief + "\nPublic interface: " + handoff, handoff, dependsOn, test: id + ".check.mjs" };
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

function diagnosis(detail) {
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
    return [summary + extra, excerpt].filter(Boolean).join("\n").slice(0, 2400);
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
  for (const id of m.deps)
    parts.push("Approved sibling ./" + id + ".mjs\n" + (byId.get(id).handoff ?? byId.get(id).brief));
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
      "The module failed its public check:\n" + feedback.detail,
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
  for (const sub of ["owners", "attempts"]) fs.mkdirSync(path.join(dir, sub));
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
    // A handoff is the operator's summary for downstream readers. Editing it
    // changes the downstream request, while the owner's own assignment is identical.
    const { handoff: _handoff, ...assignment } = m;
    const interfaces = m.deps.map((id) => byId.get(id).handoff ?? byId.get(id).brief);
    const inputs = [version, assignment, [...sources].map(([id, src]) => [id, hash(src)])];
    if (interfaces.length) inputs.push(interfaces);
    const key = hash(JSON.stringify(inputs));
    const assignmentKey = hash(JSON.stringify([version, assignment, interfaces]));
    let cached = null;
    let previousImplementation = null;
    let reuseMode = null;
    if (reuseFrom) {
      const p = path.join(home, reuseFrom, "owners", m.id + ".json");
      if (fs.existsSync(p)) {
        try {
          const old = load(p);
          const oldProduct = store.getEvidence(old.artifactRef);
          if (oldProduct?.file === m.id + ".mjs" && typeof oldProduct.source === "string"
              && hash(oldProduct.source) === old.sourceHash) {
            if (old.key === key || old.assignmentKey === assignmentKey) {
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
    for (let attemptNo = cached !== null ? 0 : 1; attemptNo <= 2; attemptNo++) {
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
          const options = {
            messages,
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
          const decoded = decode(reply);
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
        const check = await checkSources(sources, m.check, verifier, scratch, signal);
        externalOperation = false;
        record.check = check;
        save(path.join(dir, "attempts", attempt + ".json"), record);
        if (!check.pass) {
          fail(attempt, record, check.status === "infrastructure" ? "infrastructure" : "fail");
          if (!["fail", "timeout", "output-limit"].includes(check.status)) {
            held.set(m.id, check.status);
            return;
          }
          feedback = { issue: "test-failed", source, detail: diagnosis(check.detail) };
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
