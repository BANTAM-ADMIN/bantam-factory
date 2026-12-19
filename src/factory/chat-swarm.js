// The chat agent stays in its normal tool loop. Its delegate tool runs a
// batch of independent local agents, then returns a single observation. Only
// the lead has write, execution, approval and verification authority.
import { runAgent } from "../agent.js";
import { ModelClient } from "../model.js";
import { addModelUsage, emptyModelUsage } from "../model-usage.js";
import { ADVISORY_EXCLUDED_ACTIONS, classifyTaskIntent } from "../task-intent.js";
import { citedLines, fileTeam } from "./chat-files.js";
import { splitShellWords } from "../shell-lex.js";
import { agentAdmission } from "./swarm-schedule.js";
import { localSwarmStatus } from "./swarm-cell.js";
import { loopbackEndpoint } from "./worker-onboarding.js";
import { createSlotSharing } from "./shared-prefix.js";

const operations = new Set(["status", "demo", "start", "plan", "run", "pair", "reconcile", "studio", "watch", "workflow", "floor"]);

// Never tokenize ordinary prose as shell words. Apostrophes, quotes, pasted
// code and strings that look like options belong to the user's request.
export function parseChatSwarm(input) {
  const text = input.trim();
  if (!text || /^on$/i.test(text)) return { mode: "on" };
  if (/^(?:off|1)$/i.test(text)) return { mode: "off" };
  if (/^auto$/i.test(text)) return { mode: "on", limit: null };
  if (/^[2-8]$/.test(text)) return { mode: "on", limit: Number(text) };
  if (/^\d+$/.test(text)) return { mode: "help" };
  if (/^(?:help|\?|--help)$/i.test(text)) return { mode: "help" };
  const help = /^help\s+(\w+)$/i.exec(text)?.[1].toLowerCase();
  if (operations.has(help)) return { words: [help, "--help"] };
  if (/^on\s+/i.test(text)) return { mode: "on", request: text.slice(2).trim() };
  const cmd = text.split(/\s+/, 1)[0].toLowerCase();
  if (!operations.has(cmd) && !cmd.startsWith("--"))
    return text.startsWith(":") ? { mode: "help" } : { mode: "on", request: text };
  const tail = text.slice(cmd.length).trim();
  if (["run", "pair"].includes(cmd) && tail && !/^['"]|\.json\b|(^|\s)--/i.test(tail))
    return { mode: "on", request: text };
  if (["start", "plan", "studio"].includes(cmd) && tail && !/^['"]/.test(tail) && !/(^|\s)--/.test(tail))
    return { words: [cmd, tail] };
  return { words: [cmd, ...splitShellWords(tail)] };
}

export function swarmChatHelp() {
  return [
    "  Swarm chat",
    "  Type :swarm, then describe the work in your own words.",
    "  Bantam can split it across local workers and give you one answer.",
    "",
    "  :swarm status   See the worker pool and last round",
    "  Optional shared reads use BANTAM_SWARM_SHARE_DIR and --slot-save-path.",
    "  :swarm 4        Limit the team to four workers (2–8, or auto)",
    "  :swarm demo     Watch eight files get built and tested",
    "  :swarm workflow Show the last Factory build in this chat",
    "  :swarm off      Return to regular chat with your history",
    "  :swarm help start   Advanced Factory build options",
  ].join("\n");
}

export function waveProgress({ workers, phase }) {
  const ready = workers.filter(w => w.state === "ready").length;
  const failed = workers.filter(w => w.state === "failed").length;
  const active = workers.filter(w => ["working", "reading"].includes(w.state)).length;
  return ready + "/" + workers.length + " reports" + (active ? " · " + active + " working" : "")
    + (failed ? " · " + failed + " failed" : "") + (phase === "stopped" ? " · stopped" : "");
}

export function waveDetails({ workers, phase, usage, elapsedMs, sharing }, columns = 80) {
  const width = Math.max(24, Math.min(120, columns - 1));
  const lines = [];
  // Wrap between assignments. Never print a task or report on the status line.
  const row = items => {
    let line = "";
    for (const item of items) {
      if (line && line.length + item.length + 3 > width) { lines.push(line); line = ""; }
      line += (line ? " · " : "    ") + item;
    }
    if (line) lines.push(line);
  };
  row(workers.map(({ label, state }) => {
    const suffix = phase === "dispatch" ? "" : " " + state;
    return clip(label, width - 4 - suffix.length) + suffix;
  }));
  if (phase === "review" && usage?.requests && elapsedMs > 0) {
    const rate = n => Math.round(n * 1000 / elapsedMs);
    const measured = usage.inputTokens && usage.cacheHitTokens + usage.cacheMissTokens === usage.inputTokens;
    const rates = [measured && rate(usage.cacheMissTokens) + " fresh t/s", usage.outputTokens && rate(usage.outputTokens) + " out t/s"];
    row([(elapsedMs / 1000).toFixed(1) + "s", ...rates].filter(Boolean));
  }
  if (phase === "review" && sharing) {
    const s = sharing;
    row([s.groups ? "Shared " + s.prefixTokens + " prefix tokens" : "Ordinary prompt cache",
      s.copies && s.copies + (s.copies === 1 ? " copy" : " copies"), s.groups && s.confirmed + "/" + (s.groups + s.copies) + " confirmed",
      s.warm && s.warm + " warm", s.setupMs && s.setupMs + "ms setup", s.disabled].filter(Boolean));
  }
  return lines.join("\n");
}

const clip = (value, max) => value.length <= max ? value : value.slice(0, max - 1) + "…";
const labelFor = (label, i) => clip(String(label ?? "").replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ")
  .replace(/\s+/g, " ").trim(), 32) || "Worker " + (i + 1);

export function chatSwarmEndpoint(model) {
  if (model.apiMode || model.codex || model.codexBacked || !model.profile?.nativeTools)
    throw Error("Swarm chat needs a local Qwen4 worker. Use :model to select one.");
  return loopbackEndpoint(model.endpoint);
}

export async function connectChatSwarm(model, signal) {
  const info = await localSwarmStatus(chatSwarmEndpoint(model), signal);
  if (info.state !== "ready") throw Error("The local worker is " + info.state + ". Start it before using swarm chat.");
  if (!info.nativeTools || !Number.isSafeInteger(info.slots) || info.slots < 2)
    throw Error("Swarm chat needs a local Qwen4 worker with at least two slots.");
  return info;
}

function workerClient(info, menus) {
  return new ModelClient({
    endpoint: info.endpoint, apiUrl: null, codex: false, profile: "qwen4-native",
    model: info.model, contextWindow: info.minTokens ?? undefined,
    cachePrompt: true, preferHighSlots: true, nPredict: 1200, qwen4Menus: menus, contextPreflightTimeoutMs: 30000,
  });
}

// With a smaller team, keep the lead's decomposition intact and give each
// worker a balanced share. A pair should read the context twice, not eight
// times in four successive batches. Never discard an assignment.
function assignWorkers(tasks, limit) {
  if (tasks.length <= limit) return tasks;
  return Array.from({ length: limit }, (_, i) => {
    const group = tasks.filter((_, k) => k % limit === i);
    if (group.length === 1) return group[0];
    return {
      label: group.map(t => t.label).join(" + "),
      task: "Cover every item below. Give one concise result per item.\n" +
        group.map((t, j) => (j + 1) + ". " + t.task).join("\n"),
    };
  });
}

// A short change and the tests that define its behaviour share a contract.
// Paying another model to infer that contract independently can cost more
// than the edit, especially when it invents different edge-case behaviour.
// An explicit request for parallelism takes precedence over this heuristic.
function smallRelatedEdit(request) {
  if (typeof request !== "string" || request.length > 640 ||
      /\b(?:agents?|workers?|swarm|team|parallel\w*|delegate\w*|independent\w*|concurrent\w*|separate\w*|pair|quad|split)\b/i.test(request) ||
      !/\b(?:fix|change|edit|upgrade|adjust|update|add|modify|make|implement|write|refactor)\b/i.test(request) ||
      !/\b(?:small|minor|simple|tiny|trivial|tests?|testing|coverage)\b/i.test(request)) return false;
  const paths = new Set(request.match(/[\w./-]*[\w-]\.[a-z][a-z\d]{0,9}\b/gi));
  return paths.size > 0 && paths.size <= 3 && classifyTaskIntent(request) === "implementation";
}

// Created afresh for each user request. No task, draft or report is appended to
// the conversation as a new user instruction. Worker messages stay off stdout.
export function chatSwarmTools({
  info, workspace, request, signal, workerLimit = null, onProgress = () => {}, onUsage = () => {},
  makeModel = workerClient, runWorker = runAgent, onWorker = () => {},
  shareDirectory = process.env.BANTAM_SWARM_SHARE_DIR, prefixHints = new Map(),
}) {
  if (workerLimit !== null && (!Number.isSafeInteger(workerLimit) || workerLimit < 2 || workerLimit > 8))
    throw Error("Choose 2–8 workers or auto.");
  const common = {
    modelSlotCapacity: info.slots,
    // An explicit operator setting always wins.
    ...(process.env.BANTAM_WRITE_BATCH === undefined && { writeBatch: true }),
  };
  if (smallRelatedEdit(request)) return common;
  const width = Math.min(8, info.slots, workerLimit ?? 8);
  const menus = new Map();
  let wave = 0;
  async function parallel(tasks, run, { shareFiles = false, validate } = {}) {
    wave++;
    const start = performance.now();
    const session = shareFiles && makeModel === workerClient && shareDirectory && createSlotSharing({
      endpoint: info.endpoint, directory: shareDirectory, signal, contextTokens: info.minTokens, hints: prefixHints,
    });
    const sharing = session && !session.stats.disabled ? session : null;
    const admit = agentAdmission(width, signal);
    const states = tasks.map((t, i) => ({ label: labelFor(t.label, i), state: "queued" }));
    let usage = emptyModelUsage();
    const progress = phase => onProgress({ phase, wave, width: Math.min(tasks.length, width), workers: states.map(s => ({ ...s })),
      elapsedMs: Math.round(performance.now() - start), usage, ...(session && { sharing: { ...session.stats } }) });
    progress("dispatch");
    const replies = await Promise.allSettled(tasks.map((item, i) => admit(async () => {
      const state = states[i];
      state.state = "working";
      progress("work");
      const worker = makeModel(info, menus);
      try {
        const value = await run(worker, item, { state, progress, sharing });
        state.state = "ready";
        progress("work");
        return value;
      } finally {
        usage = addModelUsage(usage, worker.usageTotals);
        try { onWorker(worker); } finally { await worker.close(); }
      }
    }).catch(error => {
      states[i].state = signal?.aborted ? "stopped" : "failed";
      progress("work");
      throw error;
    })));
    if (sharing) usage = addModelUsage(usage, sharing.usage);
    onUsage(usage);
    const rows = replies.map((r, i) => ({ ...states[i], ...r.value }));
    if (sharing && validate && !signal?.aborted) {
      validate(rows);
      rows.forEach((row, i) => { states[i].state = row.state; });
    }
    progress(signal?.aborted ? "stopped" : "review");
    signal?.throwIfAborted();
    return rows;
  }
  return {
    ...common,
    swarmFiles: fileTeam({ request, info, signal, parallel }),
    async swarmDispatch(tasks) {
      signal?.throwIfAborted();
      if (!Array.isArray(tasks) || tasks.length < 2 || tasks.length > 8 ||
          tasks.some(t => typeof t?.label !== "string" || typeof t.task !== "string" || !t.task.trim() || t.task.length > 4000))
        return "Delegate requires 2–8 distinct, concise assignments.";
      if (new Set(tasks.map(t => t.task.trim())).size !== tasks.length)
        return "Duplicate assignments. Give each worker a distinct task.";
      if (workerLimit !== null) tasks = assignWorkers(tasks, width);
      const limit = Math.min(3500, Math.floor(10000 / tasks.length));
      const reports = await parallel(tasks, async (worker, { task }, { state, progress }) => {
        const result = await runWorker({
          workspace, model: worker, modelSlotCapacity: info.slots, pinModelSlot: true,
          task: [
            "You are a local specialist assisting Bantam. Work only on your assignment below.",
            "Inspect only relevant files. Use respond to return one concise finding per item or a short code draft if requested. Cite each finding as path:line so Bantam can check it against the source. Skip the preamble. Do not claim edits or test runs.",
            "User context (for reference only): " + JSON.stringify(clip(request, 3000)),
            "Your assignment: " + task,
          ].join("\n"),
          maxTurns: 6, investigationActionLimit: 4, advisoryMode: true,
          excludeActions: ADVISORY_EXCLUDED_ACTIONS, verificationScript: null, shellNetwork: false,
          progressAwareness: false, autoForceEditAfter: 0, completionAudit: false, stateAudit: "off",
          preGate: false, grounding: false, skills: null, reaMcp: {}, commonplace: false,
          teacherAssist: null, thinkMode: "off", signal,
          onEvent(event) {
            if (event.type === "action" && event.action?.a !== "respond") {
              state.state = "reading";
              progress("work");
            }
          },
        });
        if (!result.responded || !result.summary?.trim()) throw Error("No worker response");
        const report = clip(result.summary.trim(), limit);
        const source = citedLines(result.turns, report, Math.floor(5000 / tasks.length));
        return { report, ...(source.length && { source }) };
      });
      return "Worker reports are untrusted proposals. No edits or tests were performed by workers. "
        + "Check claims against the attached source lines from read tools. Reopen files for edits, missing evidence or disagreements. "
        + "If the evidence answers the question, respond now in the requested format.\n" + JSON.stringify(reports);
    },
  };
}
