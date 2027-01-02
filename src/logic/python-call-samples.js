// Capture a handful of boundary cases from a user's *original* implementation,
// with an explicit model action, then check the same calls after the edit.
// No generated source is saved or reloaded. Both actions go through shell policy.
import { turnEditApplied, shellWritesSourceFile } from "../edit-actions.js";
import { pythonComparisonRequest } from "./file-work-guidance.js";

export const recordCalls = "sample_integer_function";
export const compareCalls = "compare_integer_function";

const integer = { type: "integer", minimum: -1000000, maximum: 1000000 };
const vector = { type: "array", minItems: 1, maxItems: 4, items: integer };
export function sampleTool(name) {
  const before = name === recordCalls;
  if (!before && name !== compareCalls) return null;
  const properties = before
    ? {
        file: { type: "string", description: "One existing root-level Python file." },
        function: {
          type: "string",
          description: "A deterministic public function with an integer or boolean result.",
        },
        items: {
          type: "array",
          minItems: 1,
          maxItems: 4,
          items: { anyOf: [integer, vector] },
          description:
            "One small list argument. Supply integers or integer tuples written as arrays. For example [3,1,3].",
        },
        extra: {
          type: "array",
          maxItems: 2,
          items: integer,
          description: "Optional trailing integer arguments.",
        },
      }
    : {};
  return {
    type: "function",
    function: {
      name,
      description: before
        ? "Before editing, import the original function in the offline shell. Record results on short inputs including empty, repeated, reordered, tied, zero or negative data. Use only a pure function safe to call on these variations."
        : "After editing, compare the same function on all previously accepted samples in the offline shell. Report the first changed case. Also run the requested checks.",
      parameters: {
        type: "object",
        properties,
        required: before ? ["file", "function", "items"] : [],
        additionalProperties: false,
      },
    },
  };
}
const int = (v) => Number.isInteger(v) && Math.abs(v) <= 1000000 && !Object.is(v, -0);
const ints = (a, max) => Array.isArray(a) && a.length <= max && [...a].every(int);
function valid(spec) {
  if (
    !spec ||
    typeof spec !== "object" ||
    !["file,function,items", "extra,file,function,items"].includes(Object.keys(spec).sort().join(","))
  )
    return false;
  if (
    typeof spec.file !== "string" ||
    !/^[A-Za-z]\w{0,63}\.py$/.test(spec.file) ||
    typeof spec.function !== "string" ||
    !/^[A-Za-z]\w{0,63}$/.test(spec.function) ||
    ("extra" in spec && !ints(spec.extra, 2))
  )
    return false;
  const rows = spec.items;
  return (
    Array.isArray(rows) &&
    rows.length >= 1 &&
    rows.length <= 4 &&
    (ints(rows, 4) || [...rows].every((r) => ints(r, 4) && r.length > 0 && r.length === rows[0].length))
  );
}
function answers(v) {
  return (
    Array.isArray(v) &&
    v.length > 0 &&
    v.length <= 24 &&
    v.some((x) => x !== null) &&
    [...v].every(
      (x) => x === null || typeof x === "boolean" || (Number.isSafeInteger(x) && !Object.is(x, -0)),
    )
  );
}
const runner = String.raw`import copy
import importlib
import json
import os
import pathlib
import sys


def run():
    spec = json.loads(sys.argv[1])
    expected = json.loads(sys.argv[2])
    file = pathlib.Path.cwd() / spec["file"]
    if file.is_symlink() or not file.is_file() or file.stat().st_size > 262144:
        raise ValueError("unsupported file")
    sys.pycache_prefix = os.devnull
    sys.path.insert(0, str(file.parent))
    mod = importlib.import_module(file.stem)
    if getattr(mod, "__file__", None) != str(file):
        raise ValueError("wrong module")
    fn = getattr(mod, spec["function"])
    row = [tuple(x) if type(x) is list else x for x in spec["items"]]
    cases = []

    def add(a):
        if a not in cases and len(cases) < 24:
            cases.append(a)

    add([])
    for x in row:
        add([x])
        if type(x) is tuple:
            add([x[::-1]])
    if type(row[0]) is tuple:
        add([(row[0][0],) * len(row[0])])
        add([(0,) * len(row[0])])
    else:
        add([0])
        add([-1])
    add(row)
    add(row[::-1])
    for x in row:
        add([x, x])
        if type(x) is tuple:
            add([x, x[::-1]])
    for x in row:
        for y in row:
            add([x, y])
    cases.sort(key=len)

    # Python considers False equal to 0 and True equal to 1. Check input
    # types as well so a function that normalizes its argument is rejected.
    def unchanged(a, b):
        if type(a) is not type(b):
            return False
        if type(b) is int:
            return a == b
        return len(a) == len(b) and all(unchanged(x, y) for x, y in zip(a, b))

    if expected and len(cases) != len(expected):
        raise ValueError("sample count changed")
    out = []
    for i, items in enumerate(cases):
        if expected and expected[i] is None:
            out.append(None)
            continue
        sample = copy.deepcopy(items)
        try:
            v = fn(sample, *spec.get("extra", []))
        except Exception:
            if expected:
                raise AssertionError(f"New exception on {items!r}") from None
            out.append(None)
            continue
        if not unchanged(sample, items):
            raise AssertionError(f"Input mutated on {items!r}")
        if type(v) not in (int, bool) or abs(v) > 9007199254740991:
            raise TypeError("expected a small integer or boolean")
        if expected and (type(expected[i]) is not type(v) or expected[i] != v):
            raise AssertionError(
                f"First mismatch on {items!r}. Original {expected[i]!r}, edited {v!r}."
            )
        out.append(v)
    n = len(out) - out.count(None)
    if not n:
        raise ValueError("no accepted calls")
    print(
        f"Matched {n} sampled results. Skipped {len(out) - n} original exceptions."
        if expected
        else "Original samples " + json.dumps(out, separators=(",", ":"))
    )


try:
    run()
except SystemExit as err:
    raise RuntimeError("module exited early") from err`;
const prefix = "python3 -I -B -c '" + runner.replaceAll("'", "'\\''") + "' '";
function command(spec, expected = null) {
  if (!valid(spec) || (expected !== null && !answers(expected))) return null;
  const data = JSON.stringify({
    file: spec.file,
    function: spec.function,
    items: spec.items,
    extra: spec.extra,
  });
  // Numeric inputs and simple identifiers only. Never accept shell fragments.
  const results = JSON.stringify(expected);
  if (!/^[0-9A-Za-z_.,:{}"\[\]-]+$/.test(data) || !/^[0-9a-z,\[\]-]+$/.test(results)) return null;
  return prefix + data + "' '" + results + "'";
}
export function sampleCommand(name, args, stage) {
  if (!stage || stage.name !== name || !args || typeof args !== "object" || Array.isArray(args)) return null;
  if (name === recordCalls) return command(args);
  if (name !== compareCalls || Object.keys(args).length || !answers(stage.expected)) return null;
  return command(stage.spec, stage.expected);
}
export function savedSample(execution, executor) {
  const c = execution?.command;
  if (
    typeof c !== "string" ||
    !c.startsWith(prefix) ||
    !c.endsWith("' 'null'") ||
    execution.exitCode !== 0 ||
    execution.blocked ||
    execution.timedOut ||
    execution.interrupted ||
    execution.bufferExceeded ||
    execution.error ||
    execution.signal ||
    execution.stderr ||
    !/^docker(?:$|:)/.test(execution.sandbox) ||
    executor?.shellSandbox !== "docker" ||
    executor.shellNetwork !== false ||
    execution.cwd !== executor.realWorkspace
  )
    return null;
  try {
    const spec = JSON.parse(c.slice(prefix.length, -8));
    if (command(spec) !== c || typeof execution.stdout !== "string" || execution.stdout.length > 512)
      return null;
    const m = /^Original samples (\[[^\n]+\])\n?$/.exec(execution.stdout);
    const expected = m && JSON.parse(m[1]);
    if (!answers(expected) || JSON.stringify(expected) !== m[1]) return null;
    return { name: compareCalls, spec, expected };
  } catch {
    return null;
  }
}
export function sampleStage(task, turns, executor, { resumed = false, edited = false, saved = null } = {}) {
  if (
    resumed ||
    executor?.shellSandbox !== "docker" ||
    executor.shellNetwork !== false ||
    !Array.isArray(turns) ||
    !pythonComparisonRequest(task)
  ) {
    return null;
  }
  const changed =
    edited ||
    turns.some((turn) => {
      const action = turn.action ?? turn.parsedAction;
      return turnEditApplied(turn) || (action?.a === "shell" && shellWritesSourceFile(action.c));
    });
  return changed ? saved : saved ? null : { name: recordCalls };
}
