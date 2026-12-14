import fs from "node:fs";
import path from "node:path";
import { groupCommand } from "./public-steps.js";

// Opt-in policies for local Qwen tool loops. The executor and the turn's
// original action mask retain authority over every action.
export const agentModes = Object.freeze(["shared", "focused", "adaptive"]);

export function validateAgentMode(mode) {
  if (mode !== null && !agentModes.includes(mode))
    throw Error("--agent-mode must be " + agentModes.join(", "));
}

export function bufferProgress(mode) {
  // This override also allows a strict control run for timing comparisons.
  return mode === "adaptive" && process.env.BANTAM_FACTORY_SYNC_PROGRESS !== "1";
}

// A named, additive milestone can request one compact generation. Bind
// it to the exact local module just checked, never to a path from the model.
// Normal edits remain available on retry, rejection or external changes.
export function appendSnapshot(workspace, file, message, number) {
  if (message?.kind !== "supervisor" || message.appendTo !== file
      || !Number.isSafeInteger(number) || number < 1 || message.milestone !== number
      || typeof file !== "string" || !/^[\w-]+\.mjs$/.test(file)) return null;
  const filename = path.join(workspace, file);
  const read = () => {
    try {
      const stat = fs.lstatSync(filename);
      if (!stat.isFile() || stat.size > 8192 || stat.nlink !== 1) return null;
      const data = fs.readFileSync(filename);
      const text = data.toString("utf8");
      if (!data.equals(Buffer.from(text)) || text.includes("\0") || !text.trim()) return null;
      return text;
    } catch { return null; }
  };
  const before = read();
  return before && { file, before, current: () => read() === before };
}

// Return the original, classified proof only for the supervisor's exact,
// immediately preceding public check. Model commands and restored history
// never populate this short-lived object.
export function verifiedHandoff(pending, { generation, turn, previous, command, executedCommand }) {
  if (!pending || pending.generation !== generation || pending.turn + 1 !== turn
      || previous?.actionSource !== "factory-supervisor" || previous.action?.a !== "shell"
      || previous.action.c !== command || pending.command !== command
      || previous.verificationEvidence?.outputSha256 !== pending.evidence.outputSha256) return null;
  const shell = previous.shellExecution, proof = pending.evidence;
  if (!shell || shell.generation !== generation || shell.invalidated || shell.command !== command
      || shell.executedCommand !== executedCommand || proof.executedCommand !== executedCommand
      || shell.exitCode !== 0 || !shell.pipefail || !shell.sandbox?.startsWith("docker:")
      || shell.timedOut || shell.interrupted || shell.signal || shell.blocked || shell.error || shell.bufferExceeded
      || shell.workspaceReadOnly !== (command === groupCommand) || proof.workspaceReadOnly !== (command === groupCommand)
      || proof.command !== command || proof.configuredCommand !== command || proof.statusScope !== "execution"
      || proof.source !== "shell" || !proof.counts?.passed || proof.counts.failed !== 0 || !proof.outputSha256
      || proof.status !== "pass" || proof.generation !== generation || pending.verification.status !== "pass") return null;
  return pending;
}

// Suppress only the two machine-generated turns just acknowledged by the
// coordinator. This is a projection for prompting. The numbered history,
// diagnostic evidence, controller state and all verification gates are intact.
// A fresh milestone marker arrives out of band, never from text in a test.
export function milestoneView() {
  const hidden = new WeakMap();
  // Bind only live, numbered supervisor injections. Never recover authority
  // by looking for text in model output, arbitrary tools or old history.
  const requests = new WeakMap();
  function recordUpdate(turn, message, items) {
    if (message?.kind !== "supervisor" || !Array.isArray(items) || !items.length
        || message.milestone !== items.length || !Number.isSafeInteger(turn?.i)
        || turn.action != null || turn.parsedAction != null || !turn.observation?.endsWith(message.text)) return;
    const lines = items.map((s,i) => (i+1) + ". " + s);
    const block = "\n" + lines.join("\n") + "\n";
    const start = turn.observation.indexOf(block);
    if (start < 0 || start !== turn.observation.lastIndexOf(block)) return;
    requests.set(turn, {
      lines, original: turn.observation,
      shorter: turn.observation.slice(0,start) + "\n" + lines.at(-1) + "\n"
        + turn.observation.slice(start+block.length), abbreviated: false,
    });
  }
  // The full reminder is pinned and priced by the ordinary window first.
  // Remove a duplicate only after eviction, and only when that exact prefix
  // is already present in an earlier surviving supervisor message. If the
  // earlier message drops out, invalidate this turn's frozen prompt bytes.
  function concise(retained, cache, onChange) {
    let visible = [];
    return retained.map(turn => {
      const bound = requests.get(turn);
      if (!bound) return turn;
      const intact = turn.action == null && turn.parsedAction == null
        && turn.observation?.startsWith(bound.original);
      const n = bound.lines.length;
      const short = Boolean(intact && n>1 && visible.length === n-1
        && visible.every((line,i) => line === bound.lines[i]));
      if (short !== bound.abbreviated) {
        cache.delete(turn.i);
        bound.abbreviated = short;
        onChange?.({ turn:turn.i, number:n, omitted:short ? bound.original.length-bound.shorter.length : 0 });
      }
      if (intact) visible = bound.lines;
      if (!short) return turn;
      return { ...turn, observation: bound.shorter + turn.observation.slice(bound.original.length) };
    });
  }
  function clean(t) {
    return t?.actionSource === "factory-supervisor" && !t.controllerStop && !t.protocolViolation
      && !t.contractStateAudit && !t.contractAssertion && !t.repairHandoff && !t.failedAssertionReview
      && !t.coverageCheckRerun && !t.promptAttempts?.length && !t.contextUpdates?.length
      && !t.shellChangedPaths?.length && !t.promptPrelude && !t.rawObservation;
  }
  function remember(history, message, { command, generation, number }) {
    if (message?.kind !== "supervisor" || !Number.isSafeInteger(number) || number < 1
        || message.milestone !== number || !["node --test public.check.mjs", groupCommand].includes(command)) return false;
    const done = history.at(-1), test = history.at(-2);
    if (!clean(done) || !clean(test) || done.action?.a !== "done" || done.doneAccepted !== false
        || done.observation?.trim() !== "[project] Continue with the supervisor's next message."
        || test.action?.a !== "shell" || test.action.c !== command) return false;
    const proof = test.verificationEvidence, shell = test.shellExecution;
    if (!proof || proof.status !== "pass" || proof.command !== command || proof.generation !== generation
        || !shell || shell.command !== command || shell.exitCode !== 0 || shell.generation !== generation
        || shell.invalidated || shell.interrupted || shell.timedOut || shell.blocked
        || shell.error || shell.bufferExceeded || !shell.sandbox?.startsWith("docker:")) return false;
    for (const t of [test, done]) hidden.set(t, t.observation);
    return true;
  }
  return {
    remember, recordUpdate, concise,
    project: history => history.filter(t => !hidden.has(t) || hidden.get(t) !== t.observation || !clean(t)),
  };
}

const core = new Set(["read_file", "list_dir", "search", "write_file", "replace", "shell", "done"]);

export function selectNativeTools(legal, { mode, freshFile, preloadedCheck, followUp, turn, retry, recovery, pendingConfirmation, stagedWrite }) {
  if (!mode || mode === "shared" || recovery || retry) return legal;
  // The preservation guard retained an exact proposal. Keep confirmation
  // available while it is pending. On its first review also offer reading,
  // revising or replacing the proposal. The executor still checks the digest,
  // original write mask, and every target before accepting a confirmation.
  if (pendingConfirmation && legal.includes("confirm_edit")) {
    if (stagedWrite && mode === "adaptive" && legal.includes(stagedWrite))
      return legal.filter(verb => ["read_file","list_dir","search","write_file","replace",
        "write_batch","confirm_edit"].includes(verb));
    return legal;
  }
  // A scheduled milestone is a new edit request. Check and handoff turns
  // made by the supervisor do not themselves warrant the full recovery menu.
  if (mode === "adaptive" && freshFile && followUp && legal.includes("write_file"))
    return legal.filter(name => ["read_file", "replace", "write_file"].includes(name));
  if (turn >= 6) return legal;
  // A new, independent file has no existing bytes to preserve or import.
  // Offer a read when the public file could not be included in full. On
  // rejection or failure the normal recovery tools are available.
  if (mode === "adaptive" && freshFile && turn === 0 && legal.includes("write_file")) {
    return legal.filter(name => (!preloadedCheck && name === "read_file") || name === "write_file");
  }
  const offered = legal.filter(name => core.has(name));
  return offered.some(name => name !== "done") ? offered : legal;
}
