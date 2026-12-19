import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { runInNewContext } from "node:vm";
import { parse } from "acorn";
import { base, recursive, simple as walk } from "acorn-walk";
import { writeTextAtomic } from "../atomic-file.js";
import { nodeTestAssertionFrames } from "../failed-assertion-site.js";
import { reuseGuidance } from "../reuse-guidance.js";
import { summarizeSwarmExports } from "./swarm-peer-exports.js";
import { MODEL_PROFILES, resolveProfile } from "../profiles.js";
import { parseTestFailures } from "../logic/test-focus.js";
import { FactoryStore } from "./store.js";
import { runFactoryVerifier } from "./coding-cell.js";
import { runSwarmAgentOwner } from "./swarm-agent-owner.js";
import { measuredWorkflow, inOwner, stage as timed, saveWorkflow, recordNativeRequest } from "../workflow-profile.js";
import { acquireModelLock } from "../model-lock.js";
import { createSlotSharing } from "./shared-prefix.js";
import { WorkspaceStore } from "../workspace-store.js";
import { attachFollowUps, canGroupPublic } from "./swarm-followups.js";
import { planGroups } from "./swarm-plan-groups.js";
import { splitBrief, briefSchema, briefRouting, scopedRequirements, independentAssignments } from "./swarm-brief.js";
import { ownerPool } from "./swarm-threads.js";
import { agentAdmission, priorityOrder } from "./swarm-schedule.js";
import { readPolicy, policyOrder } from "./dispatch-policy.js";
import { bufferProgress, validateAgentMode } from "./agent-mode.js";
import { withGpuRead } from "./studio/gpu-lease.js";
import { loopbackEndpoint } from "./worker-onboarding.js";

const identifier = /^[a-z][a-z0-9-]*$/;
const maxPlannerOwners = 16;
const maxPublicReviewBytes = 16 * 1024;
const maxDirectionCharacters = 1200;
const jobIdentifier = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const hash = (value) => createHash("sha256").update(value).digest("hex");
const save = (file, value) => writeTextAtomic(file, JSON.stringify(value, null, 2) + "\n");
const load = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const version = "swarm-es-module-v1";
const system =
  "Implement one assigned JavaScript ES module. Return a JSON object with one source string containing the complete runnable code. Start directly with code. Omit Markdown, introductions and explanatory comments.";

// A clean JS realm supplies the language globals. Add the Node globals available
// in this runtime, excluding application state and the module aliases in node -e.
const handoffGlobals = new Set([
  ...runInNewContext("Object.getOwnPropertyNames(globalThis).concat(Object.getOwnPropertyNames(Object.prototype))"),
  ...`process global Buffer clearImmediate setImmediate clearInterval setInterval clearTimeout setTimeout
     queueMicrotask structuredClone atob btoa URL URLSearchParams URLPattern DOMException AbortController AbortSignal
     Event EventTarget CustomEvent CloseEvent ErrorEvent MessageEvent EventSource TextEncoder TextDecoder
     TransformStream TransformStreamDefaultController WritableStream WritableStreamDefaultController WritableStreamDefaultWriter
     ReadableStream ReadableStreamDefaultReader ReadableStreamBYOBReader ReadableStreamBYOBRequest ReadableByteStreamController
     ReadableStreamDefaultController ByteLengthQueuingStrategy CountQueuingStrategy TextEncoderStream TextDecoderStream
     CompressionStream DecompressionStream BroadcastChannel MessageChannel MessagePort Blob File Performance
     PerformanceEntry PerformanceMark PerformanceMeasure PerformanceObserver PerformanceObserverEntryList PerformanceResourceTiming
     performance fetch FormData Headers Request Response WebSocket Navigator navigator crypto Crypto CryptoKey SubtleCrypto
     Storage localStorage sessionStorage`.split(/\s+/).filter(name => name in globalThis),
]);

export function readSwarmPlan(file) {
  return normalizePlan(load(file), name => {
    if (typeof name !== "string" || !name.trim()) throw Error("each module and the final release need a Node test file");
    return fs.readFileSync(path.resolve(path.dirname(file), name), "utf8");
  });
}

// Acorn's Pattern walker already distinguishes bound names from property keys,
// default values and computed expressions. Resolve reads and writes after the
// walk so declarations are visible throughout their lexical scope.
function unboundHandoffNames(syntax) {
  const references = [];
  function scope(parent, ownsVars = false) {
    const names = Object.create(parent?.names ?? null);
    return { names, varNames: ownsVars || !parent ? names : parent.varNames };
  }
  function declare(pattern, names) {
    recursive(pattern, names, {
      VariablePattern(node) { names[node.name] = true; },
      Expression() {}, // defaults and computed keys are reads
    }, base, "Pattern");
  }
  function block(node, outer, visit) {
    base[node.type](node, scope(outer, node.type === "StaticBlock"), visit);
  }
  function reference(node, local) { references.push([node.name, local.names]); }
  recursive(syntax, scope(), {
    ImportDeclaration(node, local) {
      for (const specifier of node.specifiers) local.names[specifier.local.name] = true;
    },
    BlockStatement: block, StaticBlock: block,
    ForStatement: block, ForInStatement: block, ForOfStatement: block,
    SwitchStatement(node, outer, visit) {
      visit(node.discriminant, outer);
      const cases = scope(outer);
      for (const item of node.cases) visit(item, cases);
    },
    CatchClause(node, outer, visit) {
      const local = scope(outer);
      if (node.param) declare(node.param, local.names);
      base.CatchClause(node, local, visit);
    },
    Function(node, outer, visit) {
      const params = scope(outer);
      if (node.type !== "ArrowFunctionExpression") params.names.arguments = true;
      if (node.id) {
        params.names[node.id.name] = true;
        if (node.type === "FunctionDeclaration") outer.names[node.id.name] = true;
      }
      for (const param of node.params) {
        declare(param, params.names);
        visit(param, params, "Pattern");
      }
      visit(node.body, scope(params, true));
    },
    Class(node, outer, visit) {
      const local = scope(outer);
      if (node.id) {
        local.names[node.id.name] = true;
        if (node.type === "ClassDeclaration") outer.names[node.id.name] = true;
      }
      base.Class(node, local, visit);
    },
    VariableDeclaration(node, local, visit) {
      for (const declarator of node.declarations)
        declare(declarator.id, node.kind === "var" ? local.varNames : local.names);
      base.VariableDeclaration(node, local, visit);
    },
    Identifier: reference, VariablePattern: reference,
  });
  const missing = new Set();
  for (const [name, names] of references) {
    if (!(name in names) && !handoffGlobals.has(name)) missing.add(name);
  }
  return [...missing];
}

// Parse the same ES module the verifier will execute. The planner process
// never runs example code.
export function validateHandoffExample(id, example) {
  if (typeof example !== "string" || !example.trim() || example.length > 4096)
    throw Error("handoffExample for " + id + " must be a JavaScript test body of at most 4096 characters");
  let syntax;
  try {
    syntax = parse(handoffTest(id, example), { ecmaVersion: "latest", sourceType: "module" });
  } catch (error) {
    throw Error("invalid handoffExample for " + id + ": " + error.message);
  }
  const statements = syntax.body.filter(statement => statement.type !== "ImportDeclaration");
  const body = statements[0]?.expression?.arguments?.[1]?.body;
  if (statements.length !== 1 || body?.type !== "BlockStatement")
    throw Error("invalid handoffExample for " + id + ": expected one test body");
  const missing = unboundHandoffNames(syntax);
  if (missing.length)
    throw Error("handoffExample for " + id + " uses undeclared identifiers: " + missing.join(", "));
  let usesApi = false, checksResult = false;
  walk(body, {
    Identifier(node) { if (node.name === "api") usesApi = true; },
    CallExpression({callee}) {
      const direct = callee.type === "Identifier" && callee.name === "assert";
      const method = callee.type === "MemberExpression" && callee.object.name === "assert";
      if (direct || method) checksResult = true;
    },
  });
  if (!usesApi || !checksResult)
    throw Error("handoffExample for " + id + " must exercise api and assert an observable result");
}

export function handoffTest(id, example) {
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
  if (plan.publicReview !== undefined || plan.sharedDirection !== undefined) {
    validatePublicReview(plan.publicReview);
    if (typeof plan.sharedDirection !== "string" || !plan.sharedDirection.trim() || !plan.sharedDirection.isWellFormed()
      || [...plan.sharedDirection].length > maxDirectionCharacters)
      throw Error("sharedDirection must contain a nonempty product direction of at most " + maxDirectionCharacters + " characters");
  }
  const publicRequirements = scopedRequirements(plan);
  const exampleErrors = [];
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
    if (m.handoffExample !== undefined) {
      try { validateHandoffExample(m.id, m.handoffExample); }
      catch (error) { exampleErrors.push(error.message); }
    }
    const deps = m.dependsOn ?? [];
    if (
      !Array.isArray(deps) ||
      deps.some((id) => typeof id !== "string") ||
      new Set(deps).size !== deps.length
    )
      throw Error("invalid dependencies for " + m.id);
    return { id: m.id, brief: m.brief, deps, check: m.test, handoff,
      ...(m.handoffExample === undefined ? {} : { handoffExample: m.handoffExample }),
      ...(plan.requirements ? { requirements: publicRequirements(m.id) } : {}),
      ...(plan.publicReview !== undefined ? { publicReview: plan.publicReview, sharedDirection: plan.sharedDirection } : {}),
      ...(plan.sharedExample ? { sharedExample: plan.sharedExample } : {}) };
  });
  if (exampleErrors.length) throw Error(exampleErrors.join("\n"));
  for (const m of modules) m.check = readCheck(m.check);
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
  const finalCheck = readCheck(plan.releaseTest);
  if (!finalCheck?.trim() || modules.some(m => !m.check?.trim())) throw Error("swarm checks cannot be empty");
  const acceptance = plan.acceptanceTest === undefined ? null : readCheck(plan.acceptanceTest);
  if (acceptance !== null && (!acceptance.trim() || modules.some(m => m.check === acceptance)))
    throw Error("independent acceptance must be a separate nonempty check");
  return { modules, finalCheck, ...(acceptance && { acceptance }),
    ...(plan.generatedChecks === true && { generatedChecks: true }) };
}

async function requestJson(url, signal, body, timeoutMs = body ? 180000 : 8000, optional = false) {
  const options = body
    ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
    : {};
  const timeout = AbortSignal.timeout(timeoutMs);
  const res = await fetch(url, { ...options, redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (optional && res.status === 404) return {};
  if (!res.ok) throw Error("llama.cpp HTTP " + res.status + " " + (await res.text()).slice(0, 500));
  return res.json();
}

function countBusy(slots) {
  return slots.every(s => typeof s?.is_processing === "boolean") ? slots.filter(s => s.is_processing).length : null;
}

async function workerLayout(base, signal) {
  const [models, slots] = await Promise.all([
    requestJson(base + "/v1/models", signal),
    requestJson(base + "/slots", signal),
  ]);
  const model = models?.data?.[0]?.id;
  if (!Array.isArray(slots) || !slots.length || slots.some(s => !s || typeof s !== "object")
      || typeof model !== "string" || !model.trim())
    throw Error("local server has no model or slots");
  const slotContexts = slots.map(slot => slot.n_ctx).filter(n => Number.isSafeInteger(n) && n > 0);
  const known = slotContexts.length === slots.length;
  return {
    model, slots: slots.length,
    busy: countBusy(slots),
    minTokens: known ? Math.min(...slotContexts) : null,
    maxTokens: known ? Math.max(...slotContexts) : null,
    totalTokens: known ? slotContexts.reduce((a, b) => a + b, 0) : null,
    contextTokens: slotContexts.length ? Math.min(...slotContexts) : models.data[0].meta?.n_ctx,
  };
}

// Inspect only metadata. Do not wake a parked worker or return raw slot prompts.
export async function localSwarmStatus(endpoint = "http://127.0.0.1:8080", signal) {
  const base = loopbackEndpoint(endpoint);
  const health = await requestJson(base + "/health", signal, undefined, 8000, true);
  if (["parked", "waking", "idle", "sleeping"].includes(health.state))
    return { endpoint: base, state: health.state, model: health.model ?? null };
  const props = await requestJson(base + "/props", signal, undefined, 8000, true);
  if (props.is_sleeping) return { endpoint: base, state: "sleeping", model: props.model_alias ?? null };
  const { model, slots, busy, minTokens, maxTokens, totalTokens } = await workerLayout(base, signal);
  if (props.total_slots != null && props.total_slots !== slots)
    throw Error("inconsistent worker slot count, retry after startup");
  return { endpoint: base, state: "ready", model, slots, busy, minTokens, maxTokens, totalTokens,
    vision: props.modalities?.vision ?? null, nativeTools: MODEL_PROFILES.qwen4.match(model) };
}

// Occupancy only. Never retain slot prompts or return them to the terminal.
export async function localBusySlots(endpoint, slots, signal) {
  const current = await requestJson(loopbackEndpoint(endpoint) + "/slots", signal, undefined, 1500);
  return Array.isArray(current) && current.length === slots ? countBusy(current) : null;
}

export async function localSwarmWorker(endpoint, signal) {
  const base = loopbackEndpoint(endpoint);
  const { model, slots, contextTokens } = await withGpuRead(() => workerLayout(base, signal), signal);
  const qwen4 = MODEL_PROFILES.qwen4.match(model);
  return {
    model,
    contextTokens,
    reasoningEffort: qwen4 ? "high" : "server-default",
    slots,
    supportsRepairEdits: qwen4,
    busySlots: requestSignal => localBusySlots(base, slots, requestSignal),
    async countTokens(text, requestSignal = signal) {
      const result = await withGpuRead(() => requestJson(base + "/tokenize", requestSignal, {
        content: text, add_special: false,
      }, 30000), requestSignal);
      if (!Array.isArray(result.tokens)) throw Error("Local server returned no token count");
      return result.tokens.length;
    },
    async generate({ messages, maxTokens, thinking, seed, signal, responseSchema, timeoutMs, sharing, sharedText }) {
      const body = {
        model,
        messages,
        max_tokens: maxTokens,
        reasoning_budget_tokens: thinking,
        ...(qwen4 ? (thinking === 0 ? { reasoning_effort: "none", chat_template_kwargs: { enable_thinking: false } }
          : { reasoning_effort: "high" }) : {}),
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
      };
      const lease = sharing && await timed("model.leaseWait", () =>
        acquireModelLock({ endpoint: base, slots, signal, preferHighSlots: true, pollMs: 25 }));
      let response;
      try {
        response = await withGpuRead(async () => {
          if (lease) Object.assign(body, { id_slot: lease.slot, cache_prompt: true });
          const ticket = lease && await sharing.before(sharedText, body);
          if (ticket?.cold) body.cache_prompt = false;
          const reply = await timed("model.generate", () =>
            requestJson(base + "/v1/chat/completions", signal, body, timeoutMs));
          const hit = reply.usage?.prompt_tokens_details?.cached_tokens ?? reply.timings?.cache_n;
          if (!reply.truncated) ticket?.observe?.(hit);
          // Measure the same writer request in both arms of a comparison.
          recordNativeRequest({ result: { usage: { inputTokens: reply.usage?.prompt_tokens },
            tokens: reply.usage?.completion_tokens, timings: reply.timings, qwen4ReportedCacheHitTokens: hit,
            stoppedLimit: reply.choices?.[0]?.finish_reason === "length", truncated: reply.truncated } });
          return reply;
        }, signal);
      } finally { lease?.release(); }
      const choice = response.choices?.[0];
      return {
        finish: choice?.finish_reason ?? null,
        content: choice?.message?.content ?? "",
        usage: response.usage,
        timings: response.timings,
      };
    },
  };
}

function parsePlannerReply(reply) {
  if (reply?.finish === "length") throw Error("swarm planner reached the output limit");
  if (reply?.finish !== "stop") throw Error("swarm planner stopped without a complete proposal");
  if (typeof reply.content !== "string" || !reply.content.trim()) throw Error("swarm planner returned an empty proposal");
  try { return JSON.parse(reply.content); }
  catch { throw Error("swarm planner returned invalid JSON"); }
}

function readOperatorCheck(file) {
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile())
    throw Error("A standalone check file is required: " + path.basename(file));
  return fs.readFileSync(file, "utf8");
}

function validatePublicReview(text) {
  if (typeof text !== "string" || !text.trim() || !text.isWellFormed() || Buffer.byteLength(text) > maxPublicReviewBytes)
    throw Error("publicReview must contain nonempty UTF-8 text of at most " + maxPublicReviewBytes + " bytes");
}

function readPublicReview(file) {
  if (typeof file !== "string" || !file.trim()) throw Error("--review-file requires a file path");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  const bytes = Buffer.alloc(maxPublicReviewBytes + 1);
  let size = 0;
  try {
    if (!fs.fstatSync(fd).isFile()) throw Error("--review-file requires a regular file");
    while (size < bytes.length) {
      const read = fs.readSync(fd, bytes, size, bytes.length - size, null);
      if (!read) break;
      size += read;
    }
  } finally { fs.closeSync(fd); }
  if (size > maxPublicReviewBytes) throw Error("--review-file exceeds " + maxPublicReviewBytes + " bytes");
  let text;
  try { text = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(bytes.subarray(0, size)); }
  catch { throw Error("--review-file requires valid UTF-8 text"); }
  validatePublicReview(text);
  return text;
}

// A proposal declares interfaces. Test files and release authority belong to the operator.
export async function proposeSwarmPlan({ task, sharedExample = null, referenceModule = null, checksDir = null, reviewFile = null,
  endpoint = "http://127.0.0.1:8080", signal, worker, verifier, thinkMode = "always", scopeBrief = false, groupPlanning = false, independent = false }) {
  if (independent && (!checksDir || !scopeBrief || reviewFile !== null || referenceModule !== null))
    throw Error("--independent needs scoped requirements and --checks-dir without review or reference modules");
  if (!["auto", "always", "off"].includes(thinkMode)) throw Error("planner --think requires auto, always, or off");
  if (typeof task !== "string" || !task.trim()) throw Error("supply a task for the swarm planner");
  if (sharedExample !== null && (typeof sharedExample !== "string" || !sharedExample.trim()))
    throw Error("shared example must describe an observable result");
  const publicReview = reviewFile === null ? undefined : readPublicReview(reviewFile);
  // Preserve the local planner's output budget. A coordinator with its own
  // generation budget can plan the full operator-provided list in one call.
  const grouped = groupPlanning && scopeBrief && !publicReview && !worker?.supportsWidePlan;
  const ownerLimit = checksDir && (independent || grouped || worker?.supportsWidePlan === true) ? 48 : maxPlannerOwners;
  let ownerIds;
  if (checksDir !== null) {
    if (typeof checksDir !== "string" || !checksDir.trim()) throw Error("--checks-dir requires a directory");
    if (referenceModule !== null) throw Error("--reference-module verifies generated examples and cannot be combined with --checks-dir");
    checksDir = path.resolve(checksDir);
    readOperatorCheck(path.join(checksDir, "release.check.mjs"));
    ownerIds = fs.readdirSync(checksDir, { withFileTypes: true })
      .filter(entry => entry.isFile() || entry.isSymbolicLink())
      .map(entry => /^([a-z][a-z0-9-]*)\.check\.mjs$/.exec(entry.name)?.[1])
      .filter(id => id && id !== "release").sort();
    if (!ownerIds.length) throw Error("--checks-dir requires at least one <owner>.check.mjs");
    if (ownerIds.length > ownerLimit)
      throw Error("--checks-dir contains " + ownerIds.length + " owner checks; the planner supports at most " + ownerLimit);
  }
  let reference = null;
  if (referenceModule !== null) {
    if (typeof referenceModule !== "string" || !/^[a-z][a-z0-9-]*\.mjs$/.test(path.basename(referenceModule)))
      throw Error("--reference-module must name a known-good standalone .mjs module");
    reference = { id: path.basename(referenceModule, ".mjs"), source: fs.readFileSync(referenceModule, "utf8") };
  }
  const client = worker ?? await localSwarmWorker(endpoint, signal);
  if (independent) {
    const {parts,proposal} = independentAssignments(task,ownerIds);
    const plan = assembleProposal(task,proposal,sharedExample,checksDir,ownerIds);
    plan.routing = briefRouting(parts,proposal);
    return plan;
  }
  if (grouped && ownerIds?.length > maxPlannerOwners) {
    const parts = splitBrief(task);
    const proposal = await planGroups({client,parts,ownerIds,sharedExample,thinkMode,signal,parse:parsePlannerReply});
    // Normalize exactly once against the whole graph, including cross-group
    // edges. No owner can start until coverage and acyclicity are checked.
    const plan = assembleProposal(task,proposal,sharedExample,checksDir,ownerIds,publicReview);
    plan.routing = briefRouting(parts,proposal);
    return plan;
  }
  const string = { type: "string" };
  const moduleSchema = {
    type: "object", additionalProperties: false, required: ["id", "brief", "handoff", "dependsOn", ...(ownerIds ? [] : ["handoffExample"])],
    properties: { id: ownerIds ? { type: "string", enum: ownerIds } : string,
      brief: string, handoff: string, ...(!ownerIds && { handoffExample: string }), dependsOn: { type: "array", items: string } },
  };
  const responseSchema = { name: "swarm_plan", strict: true, schema: {
    type: "object", additionalProperties: false, required: ownerIds ? ["modules"] : ["sharedExample", "modules"],
    properties: { ...(!ownerIds && { sharedExample: { type: "object", additionalProperties: false,
      required: ["input", "operation", "expected"], properties: { input: string, operation: string, expected: string } } }),
      modules: { type: "array", items: moduleSchema, minItems: ownerIds?.length ?? 1, maxItems: ownerIds?.length ?? maxPlannerOwners } },
  } };
  if (publicReview !== undefined) {
    responseSchema.schema.required.push("sharedDirection");
    responseSchema.schema.properties.sharedDirection = {type: "string", maxLength: maxDirectionCharacters};
  }
  const parts = scopeBrief ? splitBrief(task) : null;
  if (parts) {
    moduleSchema.properties.sections = briefSchema(parts);
    moduleSchema.required.push("sections");
    responseSchema.schema.properties.shared = briefSchema(parts);
    responseSchema.schema.required.push("shared");
  }
  const messages = [
    { role: "system", content: [
      ...(parts ? [
        "The original brief is numbered. List global constraints and cross-cutting statements by number in shared. In each module's sections include the numbers needed by that owner. Cover every statement, sharing where necessary. Give concise JavaScript signatures and preserve exact return values. A returned function is callable directly. Never change it into an object or add TypeScript declarations.",
      ] : []),
      "Plan a small JavaScript ES module job. "
        + (ownerIds ? "Include every required owner exactly once. " : "Use the fewest independently testable owners; keep tightly coupled state together. ")
        + "Give each a unique lowercase identifier (letters, digits or hyphens, starting with a letter; release is reserved), one responsibility, and its exact exported JavaScript call signatures in handoff. Use the public specification for value types.",
      "For shared state, name the owner of each required transition, including failure, retry and out-of-order completion where applicable. When work can outlive the current value for a key, carry the original request object or its completion callback through each interface. Specify separately who delivers the result to the original caller and who may change the currently stored value.",
      ownerIds ? "The operator supplies the executable checks. Plan the responsibilities, public interfaces and dependencies for these required owner ids: " + ownerIds.join(", ") + "."
        : "Write handoffExample as a short executable JavaScript test body. The api binding is this module’s actual ES module namespace; assert is node:assert/strict. Define every input fixture inside its example, including sample data for injected dependencies. Exercise the exports, await asynchronous results, and assert an observable value. Trace each callback argument to its input or captured value and check the callback payload in order. If instances must be independent, interleave two of them in the owning example.",
      reuseGuidance("swarm") + "Use real dependencies through exported methods. dependsOn lists only module ids directly imported, with no cycles. "
        + (ownerIds ? "" : "Give one concrete input, sequence and expected output shared by every owner. ")
        + "Preserve all required behavior and keep independent acceptance tests outside the plan.",
      ...(publicReview !== undefined ? ["Use the public product review as evidence and creative guidance within the requirements. Write sharedDirection as a short original, concrete direction for the finished product. Put actionable responsibilities in each owner's brief, including what someone should see, do or understand on first use, what feedback follows their actions, how the experience develops, and how visuals and voice fit together where relevant."] : []),
    ].join(" ") },
    { role: "user", content: (parts ? parts.map((s,i) => "[" + (i+1) + "] " + s.trim()).join("\n") : task) + (sharedExample === null ? "" : "\nOperator example: " + sharedExample)
      + (publicReview === undefined ? "" : "\n\nPublic product review supplied by the operator:\n" + publicReview) },
  ];
  const profileLimit = resolveProfile({ modelId: client.model }).nPredict;
  // On the first call only a prompt estimate is available. Use the server's actual
  // prompt count on retry and reserve room for the added validation feedback.
  let promptTokens = Math.ceil(messages.reduce((sum, m) => sum + Buffer.byteLength(m.content), 0) / 3) + 64;
  let firstFailure;
  for (let attempt = 0; attempt < 2; attempt++) {
    const room = Number.isSafeInteger(client.contextTokens) && client.contextTokens > 0
      ? Math.max(1, client.contextTokens - promptTokens) : Infinity;
    const maxTokens = Math.min(attempt ? profileLimit : 4096, profileLimit, room);
    const thinking = thinkMode === "off" || (thinkMode === "auto" && !attempt)
      ? 0 : Math.min(1536, Math.floor(maxTokens * 3 / 8));
    const timeoutMs = maxTokens > 4096 ? 360000 : 180000;
    let reply;
    try {
      reply = await client.generate({ messages, maxTokens, thinking, timeoutMs, seed: 37 + attempt, signal, responseSchema });
    } catch (error) {
      if (!firstFailure || signal?.aborted) throw error;
      throw Error(firstFailure + "\nattempt 2 request failed: " + error.message, { cause: error });
    }
    let plan;
    let m;
    try {
      const proposal = parsePlannerReply(reply);
      plan = assembleProposal(task, proposal, sharedExample, checksDir, ownerIds, publicReview);
      if (parts) plan.routing = briefRouting(parts, proposal);
      if (reference) {
        m = plan.modules.find(item => item.id === reference.id);
        if (!m) throw Error("The plan must include the public reference module " + reference.id + ".mjs.");
      }
    } catch (error) {
      const usage = reply?.usage ?? {};
      const counts = [
        "finish_reason=" + String(reply?.finish ?? "unreported").slice(0, 40),
        "prompt_tokens=" + (usage.prompt_tokens ?? "unreported"),
        "completion_tokens=" + (usage.completion_tokens ?? "unreported"),
        "max_tokens=" + maxTokens,
      ].join(", ");
      // Leave enough room to name every omitted filesystem-derived owner.
      const feedbackLimit = Math.max(240, (ownerIds?.join(", ").length ?? 0) + 32);
      const detail = `attempt ${attempt + 1}: ${error.message.slice(0, Math.max(600, feedbackLimit))} (${counts})`;
      if (attempt === 1) throw Error(firstFailure + "\n" + detail);
      firstFailure = detail;
      const feedback = (ownerIds ? "Regenerate the complete proposal with every required owner exactly once."
        : "Regenerate the complete proposal with concise briefs and the smallest self-contained fixture for each example.")
        + " Validation failed: " + error.message.slice(0, feedbackLimit);
      messages.push({ role: "user", content: feedback });
      if (Number.isSafeInteger(usage.prompt_tokens) && usage.prompt_tokens > 0) promptTokens = usage.prompt_tokens;
      promptTokens += Buffer.byteLength(feedback) + 32;
      continue;
    }
    if (!reference) return plan;
    const checkExample = async example => {
      const result = await checkSources(new Map([[m.id, reference.source]]), handoffTest(m.id, example),
        verifier, os.tmpdir(), signal, true);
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
          ...(check.publicAssertion && {failedAssertion: check.publicAssertion}),
          failedExample: m.handoffExample, observedFailure: observation }) },
      ],
      maxTokens: 2048, thinking: thinkMode === "off" ? 0 : 512, seed: 39, signal,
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

function assembleProposal(task, proposal, sharedExample, checksDir, ownerIds, publicReview) {
  const example = proposal?.sharedExample;
  if (!Array.isArray(proposal?.modules) || proposal.modules.length > Math.max(maxPlannerOwners, ownerIds?.length ?? 0)
      || (!checksDir && ![example?.input, example?.operation, example?.expected].every(value => typeof value === "string" && value.trim())))
    throw Error("swarm planner returned an invalid proposal");
  if (ownerIds) {
    const proposed = new Set(proposal.modules.map(m => m?.id));
    const missing = ownerIds.filter(id => !proposed.has(id));
    const extra = [...proposed].filter(id => !ownerIds.includes(id));
    if (missing.length || extra.length) {
      const problems = [];
      if (missing.length) problems.push("Missing required owners: " + missing.join(", "));
      if (extra.length) problems.push("No matching owner check: " + extra.map(id => id + ".check.mjs").join(", "));
      throw Error(problems.join(". "));
    }
  }
  const validText = value => typeof value === "string" && value.isWellFormed();
  if (!checksDir && sharedExample === null) {
    if (![example.input, example.operation, example.expected].every(validText))
      throw Error("the shared example contains an unpaired Unicode surrogate; use complete characters or a plain-text description");
    sharedExample = [example.input, example.operation, "Expected: " + example.expected].join("\n");
  }
  const checkPath = name => checksDir ? path.join(checksDir, name) : name;
  const plan = { schema: 1, requirements: task, ...(sharedExample === null ? {} : {sharedExample}),
    ...(publicReview === undefined ? {} : {publicReview, sharedDirection: proposal.sharedDirection}),
    modules: proposal.modules.map(({ id, brief, handoff, dependsOn, handoffExample }) => {
      if (!validText(brief) || !brief.trim() || !validText(handoff) || !handoff.trim() || !Array.isArray(dependsOn))
        throw Error("swarm planner omitted a public interface or dependency list");
      if (!checksDir && !validText(handoffExample)) throw Error("swarm planner omitted an executable handoffExample for " + id);
      return { id, brief: brief + "\nPublic interface: " + handoff, handoff, ...(!checksDir && {handoffExample}),
        dependsOn, test: checkPath(id + ".check.mjs") };
    }), releaseTest: checkPath("release.check.mjs") };
  normalizePlan(plan, checksDir ? readOperatorCheck : name => name);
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
  if (reply.finish === "length") return { issue: "output-limit" };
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

function publicAssertionFocus(detail, check, file) {
  const lines = check.split(/\r\n|[\n\r\u2028\u2029]/);
  const notes = [];
  for (const {line, column, actual, expected} of nodeTestAssertionFrames(detail, file)) {
    const source = lines[line - 1];
    if (!source || column > source.length) continue;
    const start = Math.max(0, column - 121);
    const prefix = start ? "…" : "";
    const snippet = prefix + source.slice(start, column + 200) + (source.length > column + 200 ? "…" : "");
    const marker = (prefix + source.slice(start, column - 1)).replace(/[^\t]/g, " ") + "^";
    const value = text => text.length > 240 ? text.slice(0, 239) + "…" : text;
    notes.push(["Failing public assertion at " + path.basename(file) + ":" + line + ":" + column, snippet, marker,
      ...(actual == null ? [] : ["Actual: " + value(actual)]),
      ...(expected == null ? [] : ["Expected: " + value(expected)])].join("\n"));
    if (notes.length === 3) break;
  }
  return notes.join("\n\n");
}

function publicContract(m) {
  return m.requirements ? "Original public requirements (implement the parts owned by this file):\n" + m.requirements : "";
}

function promptFor(m, byId, feedback, peerSummary, responseIssue, contractFirst = false) {
  const parts = ["Assigned file: " + m.id + ".mjs", m.brief];
  if (m.requirements) {
    if (contractFirst) parts.unshift(publicContract(m));
    else parts.push(publicContract(m));
  }
  if (m.publicReview !== undefined) parts.push("Public product review supplied by the operator:\n" + m.publicReview,
    "Shared product direction from the coordinator:\n" + m.sharedDirection);
  if (m.ownerReview !== undefined) parts.push("Owner feedback for " + m.id + ".mjs:\n" + m.ownerReview);
  if (peerSummary) parts.push("Public exports from accepted peers in the previous job (informational). Follow the existing injection or import contract:\n" + peerSummary);
  if (m.sharedExample) parts.push("Shared integration example (use the public requirements to resolve any discrepancy):\n" + m.sharedExample);
  if (m.handoffExample) {
    if (m.handoff && !m.brief.includes(m.handoff))
      parts.push("Your exported interface in " + m.id + ".mjs:\n" + m.handoff);
    if (!feedback?.handoff) parts.push("Executable public example for your module (api is its exports):\n" + m.handoffExample);
  }
  for (const id of m.deps) {
    const dependency = byId.get(id);
    parts.push("Approved sibling ./" + id + ".mjs\n" + (dependency.handoff ?? dependency.brief));
    if (dependency.handoffExample)
      parts.push("Verified public example for " + id + " (api is that sibling’s exports):\n" + dependency.handoffExample);
  }
  if (feedback?.issue === "changed-assignment")
    parts.push(feedback.rejectedEdit
      ? "The requested edits could not be applied (" + feedback.rejectedEdit + "). Use the owner feedback to revise this accepted implementation. Return the complete file."
      : "Revise your earlier implementation against the current assignment and sibling interfaces. Return the complete file.",
      "Previous implementation of your file:\n" + feedback.source);
  if (feedback?.issue === "owner-edit")
    parts.push("Accepted implementation to edit:\n" + feedback.source);
  if (responseIssue === "output-limit")
    parts.push(
      "Your response stopped at its output limit. Return a complete, concise source file.",
    );
  if (responseIssue === "invalid-handoff")
    parts.push(
      "The previous response was not a complete source handoff. Return one JSON object with a source string.",
    );
  if (feedback?.issue === "test-failed")
    parts.push(
      (feedback.handoff ? "Your executable handoff failed:\n" : "The module failed its public check:\n") + feedback.detail,
      ...(feedback.assertion ? [feedback.assertion] : []),
      ...(feedback.publicCheck ? ["Public test source for this failure:\n" + feedback.publicCheck] : []),
      "Trace the failing fixture through your previous source. Find where an observable value, identity, or callback is lost, and fix that implementation.",
      "Previous complete candidate:\n" + feedback.source,
    );
  return [
    { role: "system", content: system },
    { role: "user", content: parts.join("\n\n") },
  ];
}

function verifySwarmCheck(work, command, timeout, options) {
  // Mount only this check's staging tree. The candidate directory remains the test's cwd.
  return runFactoryVerifier(path.dirname(work), "cd ./work && " + command, timeout, options);
}

export async function checkSources(sources, check, verifier = verifySwarmCheck, scratch, signal, publicCheck = false) {
  const dir = fs.mkdtempSync(path.join(scratch, "check-"));
  try {
    const work = path.join(dir, "work");
    fs.mkdirSync(work);
    for (const [id, source] of sources) {
      const file = id + ".mjs";
      fs.writeFileSync(path.join(work, file), source);
      // Node resolves relative imports from the checker. Both routes must load the same module instance.
      fs.symlinkSync(path.join("work", file), path.join(dir, file));
    }
    const grouped = Array.isArray(check);
    const bodies = grouped ? check : [check];
    if (grouped && (bodies.length < 2 || bodies.length > 16 ||
        bodies.some(body => typeof body !== "string" || !body.trim())))
      throw Error("invalid group of follow-up tests");
    const tests = bodies.map((body,i) => {
      const name = grouped ? "public-" + String(i+1).padStart(2, "0") + ".test.mjs" : "check.test.mjs";
      const test = path.join(dir, name);
      fs.writeFileSync(test, body, { flag: "wx" });
      return test;
    });
    const quote = test => "'" + test.replaceAll("'", "'\\''") + "'";
    const command = "node --test " + (grouped ? "--test-concurrency=1 " : "") + tests.map(quote).join(" ");
    const result = await verifier(work, command, 30000, {
      signal,
      shellSandbox: "docker",
      shellNetwork: false,
      readOnlyHostFiles: tests,
    });
    if (publicCheck && !grouped && !result.pass && result.status === "fail") {
      const [test] = tests;
      const assertion = publicAssertionFocus(result.detail, check, test);
      if (assertion) return {...result, publicAssertion: assertion};
    }
    return result;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function swarmDependencies(owner, byId, sourceFor) {
  const sources = new Map();
  function add(id) {
    if (sources.has(id)) return;
    byId.get(id).deps.forEach(add);
    sources.set(id, sourceFor(id));
  }
  owner.deps.forEach(add);
  return sources;
}

function ownerInputs(m, byId) {
  // Legacy plans use handoff as a downstream summary. Runnable examples
  // bind the exporting worker to that same interface.
  const { handoff, ...assignment } = m;
  if (m.handoffExample && handoff && !m.brief.includes(handoff)) assignment.handoff = handoff;
  const interfaces = m.deps.map(id => {
    const dependency = byId.get(id);
    const contract = dependency.handoff ?? dependency.brief;
    return dependency.handoffExample ? { contract, example: dependency.handoffExample } : contract;
  });
  return {assignment, interfaces};
}

function applyOwnerReviews(byId, requestedId, requestedReview, priorDir) {
  const file = priorDir && path.join(priorDir, "owner-reviews.json");
  const prior = file && fs.existsSync(file) ? load(file) : {};
  const effective = Object.create(null);
  for (const m of byId.values()) {
    const old = Object.hasOwn(prior, m.id) ? prior[m.id] : null;
    if (!old && m.id !== requestedId) continue;
    const {assignment, interfaces} = ownerInputs(m, byId);
    const baseAssignmentKey = hash(JSON.stringify([version, assignment, interfaces]));
    if (m.id !== requestedId && old.baseAssignmentKey !== baseAssignmentKey) continue;
    const review = m.id === requestedId ? requestedReview : old.review;
    validatePublicReview(review);
    m.ownerReview = review;
    effective[m.id] = {baseAssignmentKey, review};
  }
  return effective;
}

function previousReviewInputs(store, home, priorJob, target, byId, needEditBase) {
  let editBase = null;
  const sections = [];
  let events;
  try { events = store.load(priorJob); } catch { return {editBase, peerSummary: ""}; }
  const completed = new Map(), released = new Set();
  for (const {type, payload} of events) {
    if (type === "station.completed") completed.set(payload.stationAttempt, payload.artifactRefs);
    if (type === "station.released") released.add(payload.stationAttempt);
  }
  for (const m of byId.values()) {
    const selected = m.id === target;
    if (selected ? !needEditBase : sections.length >= maxPlannerOwners) continue;
    try {
      const receipt = load(path.join(home, priorJob, "owners", m.id + ".json"));
      const attempt = m.id + "-" + receipt.attempt;
      if (receipt.id !== m.id || !released.has(attempt) || !completed.get(attempt)?.includes(receipt.artifactRef)) continue;
      if (!selected) {
        const {assignment, interfaces} = ownerInputs(m, byId);
        if (receipt.assignmentKey !== hash(JSON.stringify([version, assignment, interfaces]))) continue;
      }
      const product = store.getEvidence(receipt.artifactRef);
      if (product.file !== m.id + ".mjs" || typeof product.source !== "string" || hash(product.source) !== receipt.sourceHash) continue;
      if (selected) editBase = {receipt, product};
      else {
        const exports = summarizeSwarmExports(product.source);
        if (exports) sections.push(m.id + ".mjs\n" + exports);
      }
    } catch { /* A missing or unverifiable artifact supplies no accepted source. */ }
  }
  if (!sections.length) return {editBase, peerSummary: ""};
  const perPeer = Math.min(1200, Math.floor((3200 - (sections.length - 1) * 2) / sections.length));
  const peerSummary = sections.map(section => section.length > perPeer ? section.slice(0, perPeer - 1) + "…" : section).join("\n\n");
  return {editBase, peerSummary};
}

export async function runFactorySwarm(options = {}) {
  return measuredWorkflow(options.measure || options.agentMode, profile => runSwarm(options, profile));
}

async function runSwarm({
  file,
  root,
  endpoint = "http://127.0.0.1:8080",
  jobId = "swarm-" + randomUUID(),
  reuseFrom,
  reviewOwner = null,
  reviewFile = null,
  reviewEdits = false,
  slots,
  maxTokens = 1200,
  agentLoop = false,
  agentMode = null,
  inFlight,
  dispatchers = 1,
  followUps = null,
  planning = null,
  reuseCheck = false,
  batchPublicChecks = false,
  compactHistory = false,
  interleaveChecks = false,
  dispatchPolicy = null,
  maxTurns = 18,
  shareDirectory,
  runAgentOwner = runSwarmAgentOwner,
  onRoute,
  onProgress,
  signal,
  worker,
  verifier,
}, profile) {
  validateAgentMode(agentMode);
  if (!Number.isSafeInteger(dispatchers) || dispatchers < 1 || dispatchers > 8
      || (dispatchers > 1 && (!agentLoop || runAgentOwner !== runSwarmAgentOwner)))
    throw Error("--dispatchers requires a built-in agent loop and 1..8 threads");
  if (inFlight !== undefined && (!agentLoop || !Number.isSafeInteger(inFlight) || inFlight < 1))
    throw Error("--in-flight requires --agent-loop and a positive integer");
  if (dispatchPolicy && (!agentLoop || agentMode !== "adaptive")) throw Error("dispatch policies require an adaptive agent loop");
  const policy = dispatchPolicy ? readPolicy(dispatchPolicy) : null;
  if (interleaveChecks && (!agentLoop || agentMode !== "adaptive" || followUps))
    throw Error("--interleave-checks requires an adaptive agent loop without follow-ups");
  if (compactHistory && !followUps) throw Error("--compact-history requires --follow-ups");
  if (batchPublicChecks && !followUps) throw Error("--batch-public-checks requires --follow-ups");
  if (reuseCheck && (!agentLoop || agentMode !== "adaptive")) throw Error("--reuse-check requires an adaptive agent loop");
  if (agentMode && !agentLoop) throw Error("--agent-mode requires --agent-loop on a swarm");
  if (agentLoop && reviewEdits) throw Error("--review-edits selects the structured edit worker and cannot be combined with --agent-loop");
  if (agentLoop && (!Number.isSafeInteger(maxTurns) || maxTurns < 1)) throw Error("--max-turns must be a positive integer");
  if (reviewEdits && (!reviewOwner || !reviewFile || !reuseFrom))
    throw Error("--review-edits requires --review-owner ID, --review-file FILE and --reuse-from JOB");
  if ((reviewOwner === null) !== (reviewFile === null))
    throw Error("swarm run requires --review-owner and --review-file together");
  if (reviewOwner !== null && (typeof reviewOwner !== "string" || !identifier.test(reviewOwner)))
    throw Error("--review-owner requires a module id");
  const plan = readSwarmPlan(file);
  const byId = new Map(plan.modules.map(m => [m.id, m]));
  if (followUps !== null) {
    if (!agentLoop || agentMode !== "adaptive" || typeof followUps !== "string" || !followUps.trim())
      throw Error("--follow-ups FILE requires --agent-loop --agent-mode adaptive");
    attachFollowUps(followUps, byId, plan.finalCheck);
    if (plan.acceptance && plan.modules.some(m => m.followUps?.some(r => r.check === plan.acceptance)))
      throw Error("acceptance cannot serve as a follow-up check");
  }
  if (reviewOwner !== null && !byId.has(reviewOwner)) throw Error("unknown --review-owner " + reviewOwner + " in the swarm plan");
  const requestedReview = reviewOwner === null ? null : readPublicReview(reviewFile);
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
  const home = path.resolve(root, "swarm"),
    dir = path.join(home, jobId);
  if (reuseFrom && !fs.existsSync(path.join(home, reuseFrom, "owners")))
    throw Error("swarm reuse job not found: " + reuseFrom);
  const reviews = applyOwnerReviews(byId, reviewOwner, requestedReview, reuseFrom && path.join(home, reuseFrom));
  const client = worker ?? (await timed("worker.discover", () => localSwarmWorker(endpoint, signal)));
  if (reviewEdits && !client.supportsRepairEdits) throw Error("--review-edits requires a worker that supports exact text edits");
  if (agentLoop && !MODEL_PROFILES.qwen4.match(client.model)) throw Error("--agent-loop requires a local Qwen4 worker with native tools");
  const width = Math.min(slots ?? client.slots, client.slots, plan.modules.length);
  // Never widen an owner's scoped brief to make a group. The planner,
  // tool-using owners and injected workers retain their own scheduling.
  const shareSession = !agentLoop && !worker && width > 1 && shareDirectory && createSlotSharing({
    directory: shareDirectory, endpoint, signal, contextTokens: client.contextTokens,
  });
  const sharing = shareSession && !shareSession.stats.disabled ? shareSession : null;
  if (inFlight !== undefined && inFlight < width) throw Error("--in-flight must be at least the active slot count");
  const outstanding = Math.min(inFlight ?? width, plan.modules.length);
  // Short fresh assignments can stage the next workspace during inference.
  // The cross-process request leases still cap actual inference at width.
  // Injected owner implementations retain the regular admission contract.
  const staging = interleaveChecks && runAgentOwner === runSwarmAgentOwner && process.env.BANTAM_MODEL_LOCK !== "0"
    ? Math.min(outstanding,2*width) : width;
  const admission = outstanding > staging || interleaveChecks ? agentAdmission(staging, signal) : run => run();
  // The contents are public tool definitions for this worker and job only.
  const toolMenus = agentMode ? new Map() : undefined;
  fs.mkdirSync(home, { recursive: true });
  const store = new FactoryStore(root);
  if (store.list().includes(jobId)) throw Error("Factory job already exists: " + jobId);
  const {editBase: reviewBase, peerSummary} = reviewOwner && reuseFrom
    ? previousReviewInputs(store, home, reuseFrom, reviewOwner, byId, reviewEdits) : {editBase: null, peerSummary: ""};
  if (reviewEdits && !reviewBase) throw Error("--review-edits requires a verified, accepted " + reviewOwner + ".mjs in " + reuseFrom);
  fs.mkdirSync(dir); // Exclusive reservation: simultaneous callers cannot share output files.
  for (const sub of ["owners", "attempts", "repairs"]) fs.mkdirSync(path.join(dir, sub));
  if (Object.keys(reviews).length) save(path.join(dir, "owner-reviews.json"), reviews);
  const revision = "tree:" + hash(JSON.stringify(plan)),
    routeRef = "route:swarm:sha256:" + hash(revision);
  const writer = store.create({ jobId, routeRef, initialProductRevision: revision });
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
    serverSlots: client.slots,
    contextTokens: client.contextTokens,
    reasoningEffort: agentLoop ? "none" : client.reasoningEffort ?? null,
    ...(agentLoop && { ownerMode: "agent-loop", ownerRuns: 0 }),
    ...(agentMode && { agentMode }),
    ...(planning && { planning }),
    ...(reuseCheck && { reuseCheck: true }),
    ...(batchPublicChecks && { batchPublicChecks: true }),
    ...(compactHistory && { compactHistory: true }),
    ...(interleaveChecks && { interleaveChecks: true }),
    ...(policy && { dispatch: { weights:policy.weights, sha256:hash(JSON.stringify(policy)) } }),
    ...(plan.generatedChecks && { generatedChecks: true }),
    slots: width,
    ...(inFlight !== undefined && { inFlight: outstanding }),
    status: "running",
    generatedCalls: 0,
    ...(shareSession && { sharing: shareSession.stats }),
    reused: [],
    owners: {},
    candidate: null,
  };
  const stateFile = path.join(dir, "result.json");
  save(stateFile, result);
  onRoute?.();
  // The in-process view reads the same committed events as a second terminal.
  // These brief, in-flight phases never change an owner's release decision.
  const phases = onProgress && new Map();
  onProgress?.({ phase: "Building", jobId, model: client.model, slots: width, serverSlots: client.slots,
    contextTokens: client.contextTokens, busySlots: client.busySlots, phases, readEvents: () => writer.events });
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-swarm-"));
  const threads = Math.min(dispatchers, staging);
  let pool;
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
  async function runOwner(m) {
    const sources = swarmDependencies(m, byId, id => artifacts.get(id).source);
    const targetedReuse = m.id === reviewOwner && Boolean(reuseFrom);
    const editBase = targetedReuse ? reviewBase : null;
    const suppliedPeers = targetedReuse ? peerSummary : "";
    const peerInterfaceKey = suppliedPeers ? hash(suppliedPeers) : null;
    let cachedPeerKey = null;
    const {assignment, interfaces} = ownerInputs(m, byId);
    const inputs = [version, assignment, [...sources].map(([id, src]) => [id, hash(src)])];
    if (interfaces.length) inputs.push(interfaces);
    const key = hash(JSON.stringify(inputs));
    const assignmentKey = hash(JSON.stringify([version, assignment, interfaces]));
    // A revised public test can recheck the accepted bytes under the same instructions and interfaces.
    const requirementsKey = hash(JSON.stringify([version, { ...assignment, check: undefined }, interfaces]));
    let cached = null;
    let previousImplementation = null;
    let reuseMode = null;
    if (reuseFrom) {
      const ownerPath = path.join(home, reuseFrom, "owners", m.id + ".json");
      const hasReleasedOwner = Boolean(editBase) || fs.existsSync(ownerPath);
      const p = hasReleasedOwner ? ownerPath : path.join(home, reuseFrom, "repairs", m.id + ".json");
      if (editBase || fs.existsSync(p)) {
        try {
          const old = editBase?.receipt ?? load(p);
          const oldProduct = editBase?.product ?? store.getEvidence(old.artifactRef);
          if (oldProduct?.file === m.id + ".mjs" && typeof oldProduct.source === "string"
              && hash(oldProduct.source) === old.sourceHash) {
            cachedPeerKey = old.peerInterfaceKey ?? null;
            const samePeerContext = !targetedReuse || cachedPeerKey === peerInterfaceKey;
            if (!hasReleasedOwner) {
              // A held candidate is only a starting point on the same inputs.
              // Replay its current checks to produce fresh diagnostics before repair.
              if (old.key === key && samePeerContext) {
                cached = oldProduct.source;
                reuseMode = "failed-public-check";
              }
            } else if (samePeerContext && (old.key === key || old.assignmentKey === assignmentKey)) {
              cached = oldProduct.source;
              reuseMode = old.key === key ? "same-inputs" : "changed-dependency-source";
            } else if (!targetedReuse && old.requirementsKey === requirementsKey) {
              cached = oldProduct.source;
              reuseMode = "changed-public-check";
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
    if (editBase && cached === null) feedback = {issue: "owner-edit", source: editBase.product.source};
    // An unusable response has no source. Keep the last complete file and its review or diagnostic.
    let responseIssue = null;
    for (let attemptNo = cached !== null ? 0 : 1; attemptNo <= 3; attemptNo++) {
      const patchTurn = attemptNo === 3;
      const reviewEditTurn = attemptNo === 1 && feedback?.issue === "owner-edit";
      if (patchTurn && (agentLoop || !client.supportsRepairEdits || feedback?.issue !== "test-failed")) break;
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
        if (agentLoop && !usedCache) {
          result.ownerRuns++;
          externalOperation = true;
          phases?.set(attempt, "queued");
          const owner = await admission(onAgentSettled => withGpuRead(() => {
            phases?.set(attempt, "working");
            return (pool?.run ?? runAgentOwner)({
              id: m.id, attempt, sources, prior: feedback?.source, agentMode, toolMenus,
              onAgentSettled: phases ? () => {
                phases.set(attempt, "checking");
                onAgentSettled?.();
              } : onAgentSettled,
              followUps: m.followUps, reuseCheck, batchPublicChecks, compactHistory, interleaveChecks: interleaveChecks && staging > width,
              task: promptFor(m, byId, feedback, suppliedPeers, null)[1].content,
              publicCheck: m.check === plan.finalCheck ? null : m.check,
              root: path.join(dir, "cells"), scratch, endpoint, modelId: client.model,
              contextWindow: client.contextTokens, capacity: interleaveChecks ? width : client.slots, maxTokens, maxTurns, signal,
              onAction: (event) => writer.append("station.telemetry", {
                stationAttempt: attempt, sourceType: "action", turn: event.turn ?? null,
                artifactRef: store.putEvidence({
                  action: event.action.a, turn: event.turn ?? null,
                  ...(typeof event.action.p === "string" && { path: event.action.p }),
                  ...(typeof event.action.c === "string" && { command: event.action.c.slice(0, 600) }),
                  ...(Array.isArray(event.action.ops) && { inspect: event.action.ops.map(op => ({ action: op?.a, path: op?.p })) }),
                }),
              // The evidence blob above stays durable. A progress line is
              // visible immediately. The next strict append on this same
              // journal flushes it before completion or release.
              }, bufferProgress(agentMode) ? { durability: "deferred" } : {}),
            });
          }, signal));
          externalOperation = false;
          record.cell = owner.cell;
          result.generatedCalls += owner.cell.performance?.modelRequests ?? 0;
          if (owner.cell.performance) writer.append("station.performance", {
            ...owner.cell.performance, stationAttempt: attempt,
          });
          if (owner.source === null) {
            record.issue = "agent-cell-held";
            save(path.join(dir, "attempts", attempt + ".json"), record);
            fail(attempt, record, "blocked");
            held.set(m.id, record.issue);
            return;
          }
          source = owner.source;
        } else if (!usedCache) {
          const limit =
            !patchTurn && responseIssue === "output-limit" ? Math.min(65536, Math.max(2200, 2 * maxTokens)) : maxTokens;
          // A labeled owner line and everything after it remain private.
          // Identical earlier public requirements can be evaluated once.
          const contract = sharing ? publicContract(m) : "";
          const label = contract.indexOf("\n" + m.id + ".mjs");
          const sharedText = label < 0 ? contract : contract.slice(0, label);
          const messages = promptFor(m, byId, feedback, suppliedPeers, patchTurn ? null : responseIssue, Boolean(sharing));
          const editing = reviewEditTurn || patchTurn;
          if (editing) {
            messages[0] = { role: "system", content: reviewEditTurn
              ? "Implement the requested owner feedback as exact text edits to the accepted JavaScript file. Preserve unrelated behavior and presentation. Return a short diagnosis explaining the requested change and up to six minimal, non-overlapping edits. Each before string must appear exactly once in the supplied file."
              : "Repair the supplied JavaScript file using exact text edits. Trace the reported failure against the executed fixture. Identify the first incorrect observation and keep each already passing scenario working. Prefer the smallest change that fixes the failure. Return a diagnosis and up to six minimal, non-overlapping edits. Each before string must appear exactly once in the original file. Preserve working behavior." };
            record.repairBaseHash = hash(feedback.source);
            if (reviewEditTurn) record.reviewEditBaseRef = editBase.receipt.artifactRef;
          }
          const options = {
            messages,
            ...(editing ? { responseSchema: repairSchema } : {}),
            maxTokens: limit,
            thinking: Math.min(256, Math.floor(maxTokens / 4)),
            seed: parseInt(hash(m.id).slice(0, 7), 16) + attemptNo,
          };
          result.generatedCalls++;
          Object.assign(record, options);
          externalOperation = true;
          const reply = await timed("model.request", () => client.generate({ ...options, signal,
            ...(sharing && { sharing, sharedText }) }));
          externalOperation = false;
          Object.assign(record, reply);
          const decoded = editing ? applyRepairEdits(feedback.source, reply) : decode(reply);
          if (decoded.issue) {
            responseIssue = decoded.issue;
            if (reviewEditTurn) feedback = {issue: "changed-assignment", source: editBase.product.source, rejectedEdit: decoded.issue};
            record.issue = decoded.issue;
            save(path.join(dir, "attempts", attempt + ".json"), record);
            fail(attempt, record);
            continue;
          }
          source = decoded.source;
          responseIssue = null;
        }
        sources.set(m.id, source);
        phases?.set(attempt, "checking");
        externalOperation = true;
        const verifyOwner = body => checkSources(sources, body, verifier, scratch, signal, body !== plan.finalCheck);
        let checkedSource = m.check;
        // When every request has already been disclosed to this owner, the
        // independent replay may run its public tests in one read-only container.
        // Hand-off examples, withheld tests, acceptance and integration stay separate.
        const combined = batchPublicChecks && !m.handoffExample && m.followUps
          && canGroupPublic([{public: m.check !== plan.finalCheck}, ...m.followUps]);
        const groupChecks = combined && [m.check, ...m.followUps.map(row => row.check)];
        let check = combined
          ? await timed("verify.ownerBatch", () => checkSources(sources, groupChecks, verifier, scratch, signal))
          : await timed("verify.owner", () => verifyOwner(checkedSource));
        if (combined) {
          check = { ...check, checks: groupChecks.map(hash) };
          record.followUpChecks = [check];
        }
        record.check = check;
        if (check.pass && m.handoffExample) {
          checkedSource = handoffTest(m.id, m.handoffExample);
          check = await timed("verify.handoff", () => verifyOwner(checkedSource));
          record.handoffCheck = check;
        }
        if (check.pass && m.followUps && !combined) {
          record.followUpChecks = [];
          if (batchPublicChecks && canGroupPublic(m.followUps)) {
            const group = m.followUps.map(r => r.check);
            check = await timed("verify.finalFollowUpBatch", () => checkSources(sources, group, verifier, scratch, signal));
            record.followUpChecks.push({ ...check, checks: group.map(hash) });
          } else for (const step of m.followUps) {
            checkedSource = step.check;
            check = await timed("verify.finalFollowUp", () => checkSources(sources, checkedSource, verifier, scratch, signal));
            record.followUpChecks.push(check);
            if (!check.pass) break;
          }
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
          const usedPeerKey = usedCache ? cachedPeerKey : peerInterfaceKey;
          save(path.join(dir, "repairs", m.id + ".json"), { key, artifactRef: failedProduct, sourceHash: hash(source),
            ...(usedPeerKey && {peerInterfaceKey: usedPeerKey}) });
          const publicCheck = !record.followUpChecks && checkedSource !== plan.finalCheck && checkedSource.length <= 6000 ? checkedSource : null;
          feedback = { issue: "test-failed", source, detail: record.followUpChecks ? "A follow-up regression check failed." : diagnosis(check.detail, sources),
            handoff: Boolean(record.handoffCheck), publicCheck,
            assertion: checkedSource !== plan.finalCheck ? check.publicAssertion : null };
          cached = null;
          continue;
        }
        const product = { file: m.id + ".mjs", source };
        const { artifactRef } = release(attempt, product, record);
        const usedPeerKey = usedCache ? cachedPeerKey : peerInterfaceKey;
        const receipt = {
          id: m.id,
          key,
          assignmentKey,
          requirementsKey,
          ...(usedPeerKey && {peerInterfaceKey: usedPeerKey}),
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
    held.set(m.id, responseIssue ?? feedback?.issue ?? "failed verification");
  }
  const running = new Map(),
    pending = new Set(policy ? policyOrder(plan.modules, policy) : agentMode === "adaptive" ? priorityOrder(plan.modules) : byId.keys());
  try {
    if (threads > 1) {
      // Initialize the shared bare repository before any worker can write to it.
      new WorkspaceStore(path.join(dir, "cells", "workspace-store"));
      pool = ownerPool(threads, signal);
      result.dispatchers = threads;
    }
    while (pending.size || running.size) {
      for (const id of pending) {
        if (running.size >= outstanding || signal?.aborted) break;
        const m = byId.get(id);
        if (!m.deps.every((d) => artifacts.has(d))) continue;
        pending.delete(id);
        running.set(
          id,
          inOwner(m.id, () => timed("owner.total", () => runOwner(m))).then(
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
    const check = await timed("verify.integration", () => checkSources(all, plan.finalCheck, verifier, scratch, signal));
    result.finalVerification = check;
    if (!check.pass) {
      fail(attempt, check);
      const failures = parseTestFailures(check.detail ?? "").map((test) => test.name);
      result.failedReleaseChecks = failures;
      const summary = failures.slice(0, 4).join(" / ");
      const rest = failures.length > 4 ? " (+" + (failures.length - 4) + " more)" : "";
      throw Error("final verification " + check.status + (summary ? " — " + summary + rest : ""));
    }
    if (plan.acceptance) {
      const acceptance = await timed("verify.acceptance", () => checkSources(all, plan.acceptance, verifier, scratch, signal));
      result.acceptance = { status: acceptance.status, pass: acceptance.pass, sha256: hash(plan.acceptance) };
      if (!acceptance.pass) {
        fail(attempt, acceptance);
        throw Error("independent acceptance " + acceptance.status);
      }
    }
    const { output, evidence } = release(
      attempt,
      { owners: plan.modules.map((m) => result.owners[m.id].artifactRef) },
      result.acceptance ? { ...check, acceptance: result.acceptance } : check,
    );
    const candidate = path.join(dir, "candidate"),
      stage = fs.mkdtempSync(path.join(dir, ".candidate-"));
    for (const [id, src] of all) fs.writeFileSync(path.join(stage, id + ".mjs"), src);
    fs.renameSync(stage, candidate);
    // A project built against examples from its own planner is a preview.
    // The traveler needs independent operator checks for job release.
    if (plan.generatedChecks && !plan.acceptance) {
      writer.append("job.completed", { productRevision: output, evidenceRefs: [evidence], outcome: "completed-unverified" });
      result.status = "completed-unverified";
    } else {
      writer.append("job.released", { productRevision: output, evidenceRefs: [evidence] });
      result.status = "released";
    }
    result.candidate = candidate;
  } catch (error) {
    await Promise.allSettled(running.values());
    writer.append("job.blocked", { code: "swarm-held", reason: error.message });
    result.status = "held";
    result.reason = error.message;
  } finally {
    await pool?.close();
    fs.rmSync(scratch, { recursive: true, force: true });
    save(stateFile, result);
    saveWorkflow(profile, path.join(dir, "workflow.json"), width);
  }
  return result;
}
