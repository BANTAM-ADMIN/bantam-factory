// Optional, job-scoped measurements. Never collect task text, message bodies,
// tool arguments, credentials, raw token IDs, directory names or error text.
import { AsyncLocalStorage } from "node:async_hooks";
import { performance, monitorEventLoopDelay } from "node:perf_hooks";
import { writeJsonAtomic } from "./atomic-file.js";

const context = new AsyncLocalStorage();
const rounded = x => Math.round(x * 1000) / 1000;
const MAX_RECORDS = 150_000;

export async function measuredWorkflow(enabled, run) {
  if (!enabled || context.getStore()) return run(null);
  const delay = monitorEventLoopDelay({ resolution: 20 });
  delay.enable();
  const workflow = { start: performance.now(), spans: [], requests: [], events: [], dropped: 0, delay };
  try {
    return await context.run({ workflow, owner: null }, () => run(workflow));
  } finally {
    delay.disable();
    workflow.closed = true;
  }
}

export function inOwner(owner, fn) {
  const parent = context.getStore();
  return parent ? context.run({ workflow: parent.workflow, owner }, fn) : fn();
}

function add({ workflow, owner }, collection, row) {
  if (workflow.closed) return;
  if (workflow[collection].length < MAX_RECORDS) workflow[collection].push({ owner, ...row });
  else workflow.dropped++;
}

// Preserves both synchronous and asynchronous calling conventions.
export function stage(name, fn) {
  const ctx = context.getStore();
  if (!ctx) return fn();
  const start = performance.now();
  const end = failed => add(ctx, "spans", {
    name, startMs: rounded(start - ctx.workflow.start),
    ms: rounded(performance.now() - start), ...(failed && { failed: true }),
  });
  try {
    const result = fn();
    if (result && typeof result.then === "function") return Promise.resolve(result).then(
      value => { end(false); return value; }, error => { end(true); throw error; });
    end(false);
    return result;
  } catch (error) { end(true); throw error; }
}

const number = v => Number.isFinite(v) && v >= 0 ? v : null;
const integer = v => Number.isSafeInteger(v) && v >= 0 ? v : null;

const tracked = new Set(["extension_history_rebase", "context_trim", "context_grow",
  "working_checkpoint_restored", "factory_handoff_verification", "factory_handoff", "follow_up", "follow_up_check",
  "done_rejected", "deliverable_missing", "factory_history_fold", "factory_reminder_fold", "factory_direct_assertion", "factory_append_offered", "factory_reply_fit", "factory_check_draft", "factory_check_proposal", "factory_public_suite", "factory_contract_updated", "factory_check_reused", "invalid_action", "turn_start", "model_failure", "history_budget_updated", "native_menu_rebase"]);

export function recordWorkflowEvent(event) {
  const ctx = context.getStore();
  if (!ctx || !tracked.has(event?.type)) return;
  const row = { type: event.type, atMs: rounded(performance.now() - ctx.workflow.start) };
  for (const key of ["beforeChars", "afterChars", "retainedTurns", "inputTokens", "historyCap", "originalBudget", "outputTokens", "turn", "generation", "number", "batch", "omitted"]) {
    if (integer(event[key]) !== null) row[key] = event[key];
  }
  if (typeof event.pass === "boolean") row.pass = event.pass;
  if (event.overflow === true) row.overflow = true;
  if (event.withOriginal === true) row.withOriginal = true;
  add(ctx, "events", row);
}

export function recordNativeRequest({ rendered, result, contextTokens, commonPrefixTokens, tools, reserve, kind = "writer" }) {
  const ctx = context.getStore();
  if (!ctx) return;
  const input = integer(result.usage?.inputTokens) ?? integer(rendered?.inputTokens);
  const hit = integer(result.qwen4ReportedCacheHitTokens ?? result.timings?.cache_n);
  const measured = input !== null && hit !== null && hit <= input;
  const headroom = contextTokens && rendered && Number.isSafeInteger(reserve)
    ? contextTokens - rendered.inputTokens - reserve - 256 : null;
  add(ctx, "requests", {
    atMs: rounded(performance.now() - ctx.workflow.start),
    kind, input, rendered: integer(rendered?.inputTokens), hit: measured ? hit : null,
    fresh: measured ? input - hit : null, output: integer(result.tokens),
    commonPrefix: integer(commonPrefixTokens), headroom,
    tools: integer(tools), reserve: integer(reserve),
    promptMs: number(result.timings?.prompt_ms), decodeMs: number(result.timings?.predicted_ms),
    ...(result.truncated && { truncated: true }), ...(result.stoppedLimit && { outputLimit: true }),
  });
}

function distribution(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const rank = p => sorted[Math.ceil(sorted.length * p) - 1];
  return { n: sorted.length, min: sorted[0], p50: rank(0.5), p95: rank(0.95), max: rank(1) };
}

function stageReport(spans) {
  let sum = 0, covered = 0, end = 0;
  for (const s of spans.sort((a, b) => a.startMs - b.startMs)) {
    sum += s.ms;
    covered += Math.max(0, s.startMs + s.ms - Math.max(end, s.startMs));
    end = Math.max(end, s.startMs + s.ms);
  }
  return { ...distribution(spans.map(s => s.ms)), errors: spans.filter(s => s.failed).length,
    sumMs: rounded(sum), coveredMs: rounded(covered) };
}

// Count time when a request, a shell or both were outstanding. This is a
// decomposition of elapsed time. It makes no inference about device activity.
export function coverage(spans, wallMs) {
  const points = [];
  for (const { name, startMs, ms } of spans) {
    const channel = name === "model.request" ? 0 : name === "tool.shell" ? 1 : -1;
    const start = Math.max(0, startMs), end = Math.min(wallMs, startMs + ms);
    if (channel < 0 || !(end > start)) continue;
    points.push([start, channel, 1], [end, channel, -1]);
  }
  const times = [0, 0, 0, 0], active = [0, 0];
  let prev = 0;
  for (const [at, channel, change] of points.sort((a,b) => a[0]-b[0])) {
    times[(active[0] ? 1 : 0) + (active[1] ? 2 : 0)] += at - prev;
    active[channel] += change;
    prev = at;
  }
  times[0] += wallMs - prev;
  return { onlyModelMs:rounded(times[1]), onlyShellMs:rounded(times[2]),
    overlapMs:rounded(times[3]), otherMs:rounded(times[0]) };
}

function totals(requests) {
  const known = requests.filter(r => r.fresh !== null);
  const sum = (rows, key) => rows.reduce((total, r) => total + (r[key] ?? 0), 0);
  const measuredInput = sum(known, "input");
  const hit = sum(known, "hit");
  return {
    count: requests.length, input: sum(requests, "input"), output: sum(requests, "output"),
    measured: known.length, measuredInput, hit: known.length ? hit : null,
    fresh: known.length ? measuredInput - hit : null, hitRate: measuredInput ? hit / measuredInput : null,
    truncated: requests.filter(r => r.truncated).length, outputLimited: requests.filter(r => r.outputLimit).length,
  };
}

export function summarizeWorkflow({ spans, requests, events = [], dropped, wallMs }, slots) {
  const groups = new Map();
  for (const s of spans) {
    if (!groups.has(s.name)) groups.set(s.name, []);
    groups.get(s.name).push(s);
  }
  const stages = Object.fromEntries([...groups].map(([name, values]) => [name, stageReport(values)]));
  const initial = new Map();
  const writers = requests.filter(r => r.kind !== "review" && r.kind !== "prefill");
  for (const r of writers) if (!initial.has(r.owner)) initial.set(r.owner, r);
  const comparable = requests.filter(r => r.commonPrefix != null && r.hit != null);
  return {
    wallMs, slots, dropped, coverage:coverage(spans,wallMs),
    counts: Object.fromEntries([...tracked].map(type => [type, events.filter(e => e.type === type).length])),
    historyOverflows: events.filter(e => e.type === "extension_history_rebase" && e.overflow).length,
    // An outstanding HTTP request includes server queue time. It is not a
    // measurement of GPU utilization. Child stages may overlap a parent.
    requestSlotFraction: wallMs && slots && stages["model.request"]
      ? stages["model.request"].sumMs / (wallMs * slots) : null,
    stages, requests: totals(requests), first: totals([...initial.values()]),
    writers: totals(writers), reviews: totals(requests.filter(r => r.kind === "review")),
    ...(requests.some(r => r.kind === "prefill") && { prefill: totals(requests.filter(r => r.kind === "prefill")) }),
    inputs: distribution(requests.map(r => r.input)),
    remainingAfterReserve: distribution(requests.map(r => r.headroom)),
    prefixShortfall: comparable.reduce((n, r) => n + Math.max(0, r.commonPrefix - r.hit), 0),
    comparableRequests: comparable.length,
    renderMismatches: requests.filter(r => r.input !== null && r.rendered !== null && r.input !== r.rendered).length,
  };
}

export function saveWorkflow(workflow, file, slots = 1) {
  if (!workflow) return;
  const { start, spans, requests, events, dropped, delay } = workflow;
  const wallMs = rounded(performance.now() - start);
  const summary = summarizeWorkflow({ spans, requests, events, dropped, wallMs }, slots);
  summary.eventLoopP95Ms = delay.count ? rounded(delay.percentile(95) / 1e6) : null;
  summary.eventLoopMaxMs = delay.count ? rounded(delay.max / 1e6) : null;
  writeJsonAtomic(file, { schema: 1, kind: "bantam.workflow", summary, requests, events, spans });
}

export function profiling() {
  return Boolean(context.getStore());
}

// Node worker threads share the process monotonic clock. Shift their relative
// timestamps back to the start of the parent workflow.
export function mergeWorkerProfile(profile) {
  const ctx = context.getStore();
  if (!ctx) return;
  const offset = profile.start - ctx.workflow.start;
  ctx.workflow.dropped += profile.dropped ?? 0;
  for (const bucket of ["spans", "requests", "events"]) {
    const field = bucket === "spans" ? "startMs" : "atMs";
    for (const row of profile[bucket]) add(ctx, bucket, { ...row, [field]: rounded(offset + row[field]) });
  }
}
