// Compare the error delivery seen by a real caller of two isolated revisions.
// Syntax selects small test inputs. Only observed behavior can fail the check.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "acorn";
import { simple as walk } from "acorn-walk";
import { runShellProcess } from "../executor.js";

const runner = fileURLToPath(new URL("./caller-compatibility-runner.mjs", import.meta.url));
const maxCases = 24;
const modulePath = name => typeof name === "string" && /\.(?:m?js)$/.test(name);

function source(root, name) {
  const file = path.resolve(root, name);
  if (!file.startsWith(root + path.sep)) return null;
  try {
    if (fs.realpathSync(file) !== file) return null;
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 256 * 1024) return null;
    return fs.readFileSync(file, "utf8");
  } catch { return null; }
}

function exportedFunctions(tree) {
  const functions = [];
  for (const entry of tree.body) {
    if (!["ExportNamedDeclaration", "ExportDefaultDeclaration"].includes(entry.type)) continue;
    const declaration = entry.declaration;
    if (["FunctionDeclaration", "ArrowFunctionExpression"].includes(declaration?.type)) {
      functions.push([entry.type === "ExportDefaultDeclaration" ? "default" : declaration.id.name, declaration]);
    } else if (declaration?.type === "VariableDeclaration") {
      for (const { id, init } of declaration.declarations) {
        if (id.type === "Identifier" && ["FunctionExpression", "ArrowFunctionExpression"].includes(init?.type))
          functions.push([id.name, init]);
      }
    }
  }
  return functions;
}

function plans(code, file) {
  let tree;
  try { tree = parse(code, { ecmaVersion: "latest", sourceType: "module" }); }
  catch { return []; }
  const imports = new Map();
  for (const node of tree.body) {
    if (node.type !== "ImportDeclaration" || !/^\.\.?\//.test(node.source.value)) continue;
    for (const spec of node.specifiers) {
      imports.set(spec.local.name, path.join(path.dirname(file), node.source.value));
    }
  }
  const result = [];
  for (const [name, fn] of exportedFunctions(tree)) {
    if (fn.generator || fn.params.length > 8) continue;
    const shapes = new Map();
    const delegated = new Map();
    const call = node => {
      if (node.callee.type === "MemberExpression" && !node.callee.computed
          && node.callee.object.name === "Array" && node.callee.property.name === "isArray"
          && node.arguments[0]?.type === "Identifier") shapes.set(node.arguments[0].name, "array");
      if (!imports.has(node.callee.name)) return;
      for (const arg of node.arguments) {
        if (arg.type === "Identifier") delegated.set(arg.name, imports.get(node.callee.name));
      }
    };
    walk(fn.body, {
      CallExpression: call, NewExpression: call,
      BinaryExpression(node) {
        if (!["==", "===", "!=", "!=="].includes(node.operator)) return;
        const expr = node.left.type === "UnaryExpression" ? node.left : node.right;
        const type = (expr === node.left ? node.right : node.left).value;
        if (expr.operator === "typeof" && expr.argument?.type === "Identifier"
            && ["function", "string", "number", "boolean"].includes(type)) shapes.set(expr.argument.name, type);
      },
    });
    const args = fn.params.map(p => p.type === "AssignmentPattern" ? "default" : shapes.get(p.name));
    if (args.includes(undefined)) continue; // No source evidence for a neutral required argument.
    for (const [index, p] of fn.params.entries()) {
      if (p.type !== "AssignmentPattern" || p.right.type !== "ObjectExpression" || !delegated.has(p.left.name)) continue;
      const inputs = [...args];
      inputs[index] = "probe";
      result.push({ file, name, parameter: p.left.name, args: inputs, dependency: delegated.get(p.left.name) });
    }
  }
  return result;
}

// Destructured defaults supply real property names. The starting revision
// decides whether a sample actually exercises an error in this dependency.
function optionSamples(dependency) {
  const samples = [null];
  let tree;
  try { tree = parse(dependency, { ecmaVersion: "latest", sourceType: "module" }); }
  catch { return samples; }
  const keys = new Set();
  walk(tree, { ObjectPattern(node) {
    for (const p of node.properties) {
      if (p.computed || p.key?.type !== "Identifier" || p.value?.type !== "AssignmentPattern") continue;
      const key = p.key.name;
      if (keys.has(key) || keys.size >= 4) continue;
      keys.add(key);
      if (typeof p.value.right.value === "number") samples.push({ [key]: 0 });
      samples.push({ [key]: null });
    }
  } });
  return samples;
}

async function observe(root, cases, options, baseline = false) {
  // Docker enforces a read-only mount. Explicit host mode needs a disposable
  // copy so a module's ordinary initialization cannot edit the job's files.
  let scratch;
  let run;
  try {
    if (options.shellSandbox === "host") {
      scratch = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-caller-"));
      fs.cpSync(root, scratch, { recursive: true, verbatimSymlinks: true });
    }
    run = await runShellProcess(scratch ?? root, 'node "$BANTAM_CALLER_RUNNER"', {
      ...options, shellNetwork: false, workspaceReadOnly: true, readOnlyHostFiles: [runner],
      envOverrides: {
        BANTAM_CALLER_RUNNER: runner, BANTAM_CALLER_CASES: JSON.stringify(cases),
        BANTAM_CALLER_BASELINE: baseline ? "1" : "0",
      },
      timeoutMs: Math.min(options.timeoutMs, 5000),
    });
  } finally {
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  }
  if (run.aborted || options.signal?.aborted) return { status: "interrupted" };
  if (run.timedOut || run.code === 127) return { status: "unavailable" };
  if (run.error || run.code !== 0 || run.bufferExceeded) return { status: "infrastructure" };
  try {
    const frames = run.stdout.split("\n").filter(line => line.startsWith("BANTAM_CALLER_RESULT "));
    if (frames.length !== 1) return { status: "infrastructure" };
    const rows = JSON.parse(frames[0].slice("BANTAM_CALLER_RESULT ".length));
    if (Array.isArray(rows) && rows.length === cases.length && rows.every(r => r === null
        || (["throw", "reject", "return"].includes(r.channel) && (r.site === null || typeof r.site === "string")
          && (r.error === null || typeof r.error === "string")))) return { rows };
  } catch { /* An incomplete observation is never a passing measurement. */ }
  return { status: "infrastructure" };
}

export async function checkCallerCompatibility({ baselineRoot, readBaseline, candidateRoot, changedPaths, options }) {
  const cases = [];
  for (const file of new Set(changedPaths.filter(modulePath))) {
    if (cases.length >= maxCases) break;
    const after = source(candidateRoot, file);
    if (!after) continue;
    const before = readBaseline(file);
    if (!before || before === after) continue;
    for (const plan of plans(before, file)) {
      const dependency = source(candidateRoot, plan.dependency);
      if (!dependency || dependency !== readBaseline(plan.dependency)) continue;
      for (const value of optionSamples(dependency)) {
        if (cases.length >= maxCases) break;
        cases.push({ ...plan, value });
      }
    }
  }
  if (!cases.length) return null;
  const prior = await observe(baselineRoot(), cases, options, true);
  if (prior.status === "unavailable") return { pass: true, status: "unverified-baseline", compared: 0 };
  if (!prior.rows) return { pass: false, status: prior.status, detail: "Caller compatibility baseline could not be measured." };
  const comparable = cases.flatMap((plan, i) => prior.rows[i]?.site ? [{ plan, before: prior.rows[i] }] : []);
  if (!comparable.length) return null;
  const current = await observe(candidateRoot, comparable.map(row => row.plan), options);
  if (!current.rows) return { pass: false, status: current.status, detail: "Caller compatibility candidate could not be measured." };
  const findings = [];
  for (const [index, { plan, before }] of comparable.entries()) {
    const after = current.rows[index];
    if (!after) return { pass: false, status: "unverified-caller", detail: `Could not call ${plan.file} export ${plan.name} in the candidate after observing its baseline error.` };
    if (before.channel !== after.channel) {
      findings.push({ ...plan, before: before.channel, after: after.channel, error: before.error, site: before.site });
    }
  }
  if (!findings.length) return { pass: true, status: "pass", compared: comparable.length };
  const examples = findings.slice(0, 4).map(({ file, name, parameter, value, before, after, error, dependency }) =>
    `${file} export ${name}, ${parameter}=${JSON.stringify(value)} (${error} from ${dependency}): baseline ${before}, candidate ${after}.`);
  return { pass: false, status: "caller-compatibility", findings,
    detail: examples.join("\n") + "\nPreserve the measured caller behavior while repairing the requested bug." };
}
