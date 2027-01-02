// A library can have many input cases but only one process invocation.
// Recognize a narrow, common assertion shape in an actual post-edit run.
// Never evaluate the program here or take printed test output as proof.
import { editPaths, turnEditApplied } from "../edit-actions.js";

export function functionTarget(task, turns) {
  if (
    typeof task !== "string" ||
    task.length > 12000 ||
    /\b(?:cli|command[- ]line|commands?|scripts?|executables?|entry[- ]?point|main|__main__|argv|argparse|stdin|stdout|stderr|exit\w*|flags?|shell|terminals?|subprocess|console|packages?)\b|--[a-z]/i.test(
      task,
    )
  )
    return null;
  // Ambiguous entry points and multi-module paths keep process-level checks.
  if (/\bpython3?\s+(?:-m\b|(?:-\w+\s+)*[\w./-]+\.py\b)|[\\/][\w.-]+\.py\b/i.test(task)) return null;
  const files = new Set([...task.matchAll(/(?<![\w./-])([a-zA-Z]\w*)\.py\b/g)].map((m) => m[1]));
  const names = new Set(
    [...task.matchAll(/(?<![\w.])([a-zA-Z]\w*)\([a-zA-Z_]\w*(?:\s*,\s*[a-zA-Z_]\w*)*\)/g)].map((m) => m[1]),
  );
  const qualified = new Set(
    [...task.matchAll(/(?<![\w.])([a-zA-Z]\w*\.[a-zA-Z]\w*)\((?:[a-zA-Z_]\w*(?:\s*,\s*[a-zA-Z_]\w*)*)?\)/g)].map(
      (m) => m[1],
    ),
  );
  if (qualified.size) {
    if (qualified.size !== 1 || names.size !== 0) return null;
  } else if (files.size !== 1 || names.size !== 1 || !/\b(?:functions?|signatures?|returns?)\b/i.test(task))
    return null;
  const [module, name] = qualified.size ? [...qualified][0].split(".") : [[...files][0], [...names][0]];
  const symbol = qualified.size ? module + "." + name : name;
  if ([...task.matchAll(/(?<![\w.])([\w.]+)\(/g)].some((m) => m[1] !== symbol)) return null;
  const file = module + ".py";
  if (!files.has(module)) return null;
  const changes = new Set();
  // A module-level function can survive the removal of a dependency.
  // Require an actual deletion for each other named Python source.
  const retired = new Set();
  for (const t of turns) {
    const action = t.action ?? t.parsedAction;
    if (turnEditApplied(t))
      for (const p of editPaths(action)) {
        if (action.a === "delete_file") {
          if (!qualified.size || p === file || !p.endsWith(".py") || !files.has(p.slice(0, -3))) return null;
          retired.add(p.slice(0, -3));
        } else if (!(qualified.size && /^[\w-]+\.md$/i.test(p) && task.includes(p))) changes.add(p);
      }
    if (
      t.sourceEditedByShell ||
      (action?.a === "shell" &&
        /(?:^|[\s/])(?:python3?\s+(?:-m\s+\w+|(?:-\w+\s+)*[^\s]+\.py)|\.\/[\w.-]+\.py)(?:\s|$)/.test(action.c))
    )
      return null;
  }
  if (changes.size !== 1 || !changes.has(file) || files.size !== 1 + retired.size) return null;
  return { module, name };
}

function inlineBody(command) {
  if (typeof command !== "string" || !command || command.length > 24000) return null;
  const match = /^(?:cd \/workspace && )?python3? -c (["'])([\s\S]+)\1$/.exec(command.trim());
  if (!match || match[2].includes(match[1])) return null;
  // Decline substitutions, escapes and continuations. An escaped dollar in
  // a double-quoted comment is literal, e.g. a currency amount.
  const body =
    match[1] === '"' ? match[2].replace(/^[ \t]*#[^\n]*/gm, (comment) => comment.replaceAll("\\$", "")) : match[2];
  if (/[\\`$]/.test(body)) return null;
  return body;
}

const number = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const word = /(?:True|False|None|[()[\],:{}]|'[^']*'|"[^"]*")/y;

// Accept only scalar literals, collection punctuation and whitespace.
// The interpreter already accepted the syntax. Do not interpret expressions.
function literalKey(text) {
  const parts = [];
  for (let i = 0; i < text.length; ) {
    if (/[ \t]/.test(text[i])) {
      i++;
      continue;
    }
    if (text[i] === "-" && parts.length && !["(", "[", "{", ",", ":"].includes(parts.at(-1))) return null;
    number.lastIndex = word.lastIndex = i;
    const part = (number.exec(text) ?? word.exec(text))?.[0];
    if (!part) return null;
    // The input grammar excludes escapes. Different quote choices for
    // the same literal must not make a second sample.
    parts.push(/^['"]/.test(part) ? JSON.stringify(part.slice(1, -1)) : part);
    i += part.length;
  }
  return parts.length ? JSON.stringify(parts) : null;
}

function assertionInputs(command, { module, name }) {
  const body = inlineBody(command);
  if (!body) return [];
  const lines = body.split(/\r?\n/).filter((s) => s.trim() && !/^\s*#/.test(s));
  const header = lines.shift()?.trim();
  const symbol =
    header === `import ${module}` ? `${module}.${name}` : header === `from ${module} import ${name}` ? name : null;
  if (!symbol) return [];
  const args = [];
  // Count only the consecutive, unconditional prefix of the script. Ignore
  // anything after an assignment, branch, wrapper, print or unrelated line.
  for (const line of lines) {
    if (line.length > 1600 || line.includes("'''") || line.includes('"""')) break;
    const m = /^assert[ \t]+(\w+(?:\.\w+)?)\((.*)\)[ \t]*(?:==|is\b)[ \t]*(.*)$/.exec(line);
    if (!m || m[1] !== symbol) break;
    const key = literalKey(m[2]);
    const want = m[3].replace(/\s*,\s*(?:'[^']*'|"[^"]*")\s*$/, "");
    if (!key || !literalKey(want)) break;
    args.push(key);
  }
  return args;
}

export function sufficientFunctionChecks(turns, target, generation) {
  const distinct = new Set();
  for (const t of turns) {
    const a = t.action ?? t.parsedAction,
      run = t.shellExecution,
      evidence = t.verificationEvidence;
    if (
      a?.a !== "shell" ||
      !run ||
      run.command !== a.c ||
      run.executedCommand !== a.c ||
      run.exitCode !== 0 ||
      run.timedOut ||
      run.interrupted ||
      run.bufferExceeded ||
      run.blocked ||
      run.error ||
      run.invalidated ||
      run.signal ||
      run.aborted ||
      !Number.isInteger(run.generation) ||
      run.generation !== generation ||
      (evidence && (evidence.status !== "pass" || evidence.uncertainty || evidence.generation !== generation))
    )
      continue;
    for (const key of assertionInputs(a.c, target)) distinct.add(key);
  }
  return distinct.size >= 2;
}
