import { READ_ONLY_ACTION_VERBS } from "../action-protocol.js";

const reads = new Set(READ_ONLY_ACTION_VERBS);
function isRead(action) {
  return reads.has(action?.a) || (action?.a === "inspect" && Array.isArray(action.ops)
    && action.ops.length > 0 && action.ops.every(op => reads.has(op?.a)));
}

// A native answer needs only one channel. A plain text reply already
// becomes a validated respond action. Keep the full tool list for changes,
// retries, verification, or any action whose effects we cannot establish.
export function canReplyDirectly(verbs, turns) {
  return verbs.includes("respond") && verbs.includes("done")
    && verbs.some(v => reads.has(v))
    && turns.every(t => isRead(t.action ?? t.parsedAction));
}

// The build-first guard should never turn a request for different wording
// into an instruction to create a file. Keep actual software requests intact.
export function isWordingRequest(request) {
  const text = String(request);
  return /\bmake\s+(?:it|(?:this|that|the)(?:\s+(?:text|message|sentence|reply|draft|wording))?)\s+(?:sound|read\s+(?:more|better|naturally)|more\s+(?:formal|casual|concise|polite)|shorter|friendlier|clearer)\b/i.test(text)
    && !/\b(?:build|implement|create|save|files?|code|app|scripts?|program|component|write to|function|command|page|module|test|interface|website|project)\b|[\\/]|[\w-]\.\w{1,8}\b/i.test(text);
}
