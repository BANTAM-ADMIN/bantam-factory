// "Have you run the thing you built?"
//
// v15 edited the CLI twelve times and never once executed `bantam exec`. It
// crashed on the first invocation — a fact available for the price of one
// shell command, which the model never spent. Claude and Codex both drove
// their new command by hand before calling it done; BANTAM tested the SUITE
// and never the FEATURE.
//
// The task text names the invocation. Extract it, watch whether the model ever
// runs it, and say so plainly.

import { shellSegments, splitShellWords } from "./shell-lex.js";

const NODE_ENTRY_RE = /^node\s+((?:\.\.?\/|\/)?[\w./-]+\.[mc]?js)(?:\s+[-\w./=]+)*$/;
const TIMED_COMMAND = /^timeout\s+(?:-k\s+\d+(?:\.\d+)?[smh]?\s+)?\d+(?:\.\d+)?[smh]?\s+/;

const INVOCATION_RE = /^[a-z][\w.-]*\s+[a-z][\w-]*/i;

// Words that are not a command being built (the verify command, a package
// manager, the test runner).
const NOT_A_DELIVERABLE = /^(npm|npx|node\s+--test|pnpm|yarn|pip|python|go|cargo|git)\b/i;

/** The command the task is asking the model to BUILD, e.g. "bantam exec". */
export function deliverableCommand(task) {
  const text = String(task ?? "");
  for (const [, source] of text.matchAll(/`([^`\r\n]{1,160})`/g)) {
    const literal = source.trim().replace(/\s+/g, " ");
    if (NODE_ENTRY_RE.test(literal)) return literal;
    const candidate = INVOCATION_RE.exec(literal)?.[0];
    if (!candidate || /^node\s/i.test(candidate) || NOT_A_DELIVERABLE.test(candidate)) continue;
    return candidate;
  }
  return null;
}

/** Did this shell command actually invoke it? Tolerates ./bin/x.js and node prefixes. */
export function invokesCommand(shellCommand, deliverable) {
  if (!deliverable) return false;
  if (NODE_ENTRY_RE.test(deliverable)) {
    const expected = splitShellWords(deliverable);
    return shellSegments(shellCommand).some(segment => {
      const words = splitShellWords(segment.replace(TIMED_COMMAND, ""));
      if (words.some(word => /^(?:\d+)?</.test(word))) return false;
      const redirectAt = words.findIndex(word => /^(?:\d+)?>/.test(word));
      const actual = redirectAt < 0 ? words : words.slice(0, redirectAt);
      return actual.length === expected.length && actual.every((word, index) =>
        index === 1 ? word.replace(/^\.\//, "") === expected[index].replace(/^\.\//, "")
          : word === expected[index]);
    });
  }
  const [bin, sub] = deliverable.split(" ");
  const c = String(shellCommand ?? "");
  const binRe = new RegExp(`(^|[\\s/])${escape(bin)}(\\.js)?\\b`, "i");
  if (!binRe.test(c)) return false;
  return sub ? new RegExp(`\\b${escape(sub)}\\b`).test(c) : true;
}

function escape(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function smokeNudge(deliverable, edits) {
  return `\n[smoke] After ${edits} edits, the task invocation \`${deliverable}\` still needs a direct check. Run \`${deliverable}\` with the specified arguments and normal defaults. Check its exit, visible output, and the files the program or supplied inputs say it will produce. For a long-running program, bound the observation from outside the program.`;
}
