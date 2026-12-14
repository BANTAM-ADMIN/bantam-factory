// A read-only report on a single run. The traveler remains the authority
// for whether the product was released.
import fs from "node:fs";
import path from "node:path";
import { coverage } from "../workflow-profile.js";

const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
const valid = value => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(value);
const ms = n => n == null ? "—" : n < 1000 ? Math.round(n) + "ms" : (n / 1000).toFixed(2) + "s";
const pct = n => n == null ? "unknown" : (n * 100).toFixed(1) + "%";
const count = n => Number.isFinite(n) ? n.toLocaleString("en-US") : "unknown";
const speed = n => Number.isFinite(n) ? n.toFixed(1) : "unknown";

// Use one elapsed build interval across all slots, including verification.
// Summing request durations would count concurrent time more than once.
export function workflowThroughput({ wallMs, dropped, requests }, records) {
  const known = !dropped && wallMs > 0 && requests.count > 0 && requests.count === records.length;
  const rate = key => known && records.every(row => Number.isFinite(row[key]))
    ? Math.round(requests[key] * 10000 / wallMs) / 10 : null;
  return { freshPerSecond: rate("fresh"), outputPerSecond: rate("output") };
}

export function workflowReport(root, id) {
  if (!valid(id)) throw Error("expected a job id");
  const profiles = ["swarm", "jobs"].map(group => path.join(root, group, id))
    .filter(dir => fs.existsSync(path.join(dir, "workflow.json")));
  if (profiles.length !== 1) throw Error(profiles.length ? "ambiguous job id" : "no workflow measurements for " + id);
  const dir = profiles[0];
  const swarm = path.dirname(dir) === path.join(root, "swarm");
  const { kind, schema, summary, requests, events, spans } = read(path.join(dir, "workflow.json"));
  const resources = path.join(dir, "resources.json");
  const state = read(path.join(dir, swarm ? "result.json" : "manifest.json"));
  if (kind !== "bantam.workflow" || schema !== 1) throw Error("unsupported workflow measurements");
  const owners = new Map();
  function owner(key) {
    const id = key ?? "solo";
    if (!valid(id)) throw Error("invalid owner");
    if (!owners.has(id)) owners.set(id, { id, ms: 0, requests: 0, input: 0, fresh: 0, output: 0,
      peakInput: 0, lowestHeadroom: null, trims: 0, failures: 0 });
    return owners.get(id);
  }
  for (const span of spans) {
    if (span.name === (swarm ? "owner.total" : "agent.run")) owner(span.owner).ms += span.ms;
  }
  for (const r of requests) {
    const item = owner(r.owner);
    item.requests++;
    item.input += r.input ?? 0;
    item.output += r.output ?? 0;
    item.fresh = r.fresh == null || item.fresh == null ? null : item.fresh + r.fresh;
    item.peakInput = Math.max(item.peakInput, r.input ?? 0);
    if (r.headroom != null) item.lowestHeadroom = Math.min(item.lowestHeadroom ?? Infinity, r.headroom);
  }
  for (const e of events) {
    if (e.type === "context_trim" || e.overflow) owner(e.owner).trims++;
    if (e.type === "follow_up_check" && !e.pass) owner(e.owner).failures++;
  }
  return { id, ...(fs.existsSync(resources) && {resources:read(resources)}), status: state.status, mode: state.agentMode ?? "default", ...summary,
    throughput: workflowThroughput(summary, requests),
    coverage:summary.coverage ?? coverage(spans,summary.wallMs), ...(state.planning && {planning:state.planning}),
    owners: [...owners.values()].sort((a, b) => b.ms - a.ms) };
}

export function formatWorkflowReport(r) {
  const totals = r.requests, counts = r.counts;
  const lines = [
    "Bantam workflow  " + r.id + "  " + r.status + "  " + r.mode,
    ...(r.planning ? [(r.planning.independent ? "Operator assignments   " : "Local planner  " + r.planning.calls.length + " calls   ") + ms(r.planning.ms)
      + "   plan + build " + ms(r.planning.ms + r.wallMs)] : []),
    ms(r.wallMs) + " build   " + r.slots + " slots   " + r.owners.length + " owners",
    ...(r.throughput && totals.count ? ["Build throughput   " + speed(r.throughput.freshPerSecond)
      + " fresh input tok/s   " + speed(r.throughput.outputPerSecond) + " output tok/s   (all slots, including checks)"] : []),
    totals.count + " profiled model calls   " + count(totals.output) + " output tokens",
    count(totals.input) + " input   " + count(totals.fresh) + " fresh   " + count(totals.hit)
      + " cached (" + pct(totals.hitRate) + ", measured on " + totals.measured + "/" + totals.count + " calls)",
    "First requests   " + count(r.first.input) + " input   " + count(r.first.fresh) + " fresh",
    "Peak prompt " + count(r.inputs?.max) + "   least spare context after reply and margin " + count(r.remainingAfterReserve?.min),
    r.historyOverflows + " history compactions   " + counts.context_trim + " prompt trims   " + counts.native_menu_rebase
      + " menu resets   " + count(counts.factory_reply_fit) + " shortened reply budgets   " + totals.truncated + " input truncations   " + totals.outputLimited + " output limits",
    "Completion objections " + count(counts.done_rejected) + "   missing output reminders " + count(counts.deliverable_missing)
      + "   compacted supervisor pairs " + count(counts.factory_history_fold)
      + "   reminder updates " + count(counts.factory_reminder_fold) + "   additions offered " + count(counts.factory_append_offered),
    "Reused exact supervisor results " + count(counts.factory_check_reused)
      + "   grouped public test runs " + count(r.stages?.["verify.publicSuite"]?.n ?? 0)
      + "   missing tokens from measured common prefixes " + count(r.prefixShortfall),
    "Main event loop longest delay " + ms(r.eventLoopMaxMs) + "   outstanding request time / slot capacity " + pct(r.requestSlotFraction),
  ];
  if (r.coverage) {
    const {onlyModelMs,onlyShellMs,overlapMs,otherMs}=r.coverage;
    lines.push("Elapsed time   requests only " + ms(onlyModelMs) + "   shells only " + ms(onlyShellMs)
      + "   both " + ms(overlapMs) + "   neither " + ms(otherMs));
  }
  if (r.resources?.schema===1) {
    const {system,device,layout,storage,profile} = r.resources;
    lines.push("Local profile " + profile + "   journal " + storage + "   context " + count(layout?.tokens)
      + " per slot   CPU expert layers " + count(layout?.cpu_layers)
      + (layout?.prefix ? "   GPU preferred prefix " + count(layout.prefix) : ""));
    if (device) lines.push("Device-wide GPU activity " + count(device.meanUtilPct) + "%   "
      + count(device.minFreeMiB) + " MiB minimum sampled free   " + count(device.meanWatts) + " W average");
    if (system) lines.push("Logical CPUs used   model " + count(system.serverCores) + "   client " + count(system.clientCores)
      + "   other including Docker " + count(system.otherCores),
      "Model process I/O   " + count(system.serverReadMiB) + " MiB read   " + count(system.serverWriteMiB)
      + " MiB written   " + count(system.serverMajorFaults) + " major page faults");
  }
  if (r.dropped) lines.push("Partial capture. " + r.dropped + " records omitted.");
  if (r.renderMismatches) lines.push(r.renderMismatches + " rendered token counts differed from the server.");
  lines.push("", "Stage                   Calls     p50       p95      Covered     Sum");
  for (const [name, row] of Object.entries(r.stages).sort((a,b) => b[1].coveredMs - a[1].coveredMs)) {
    lines.push(name.padEnd(24) + String(row.n).padStart(5) + ms(row.p50).padStart(9) + ms(row.p95).padStart(10)
      + ms(row.coveredMs).padStart(12) + ms(row.sumMs).padStart(10));
  }
  lines.push("Covered counts overlapping calls within each stage once. Stages overlap each other.",
    "Request time includes server queuing. GPU utilization is measured separately.",
    "", "Slowest owners           Time   Calls    Fresh     Peak    Spare   Trims");
  for (const o of r.owners.slice(0, 10)) {
    lines.push(o.id.padEnd(21) + ms(o.ms).padStart(8) + String(o.requests).padStart(7)
      + count(o.fresh).padStart(9) + count(o.peakInput).padStart(9) + count(o.lowestHeadroom).padStart(9)
      + String(o.trims).padStart(8));
  }
  return lines.join("\n");
}
