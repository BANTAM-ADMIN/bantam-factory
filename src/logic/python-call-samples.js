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
        ? "Request a paired offline Python check. Run the original now on short lists, reversals, one-shot iterators and 128 items with small integer offsets. In unattended runs, request a comparison after direct edits to this file. Only for safe pure functions."
        : "Run the edited function in Python on the accepted samples. Report a mismatch or the matched count and any paired timing. Also run required suites.",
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
    Object.keys(spec).some((k) => !["file", "function", "items", "extra"].includes(k)) ||
    !["file", "function", "items"].every((k) => Object.hasOwn(spec, k))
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
// Build a bounded set once. The same ordering supplies the Python runner,
// validates the receipt size and labels examples in the model observation.
function casesFor({ items }) {
  const cases = new Map();
  function add(xs) {
    if (cases.size < 24) cases.set(JSON.stringify(xs), xs);
  }
  add([]);
  for (const x of items) {
    add([x]);
    if (Array.isArray(x)) add([[...x].reverse()]);
  }
  if (Array.isArray(items[0])) {
    add([items[0].map(() => items[0][0])]);
    add([items[0].map(() => 0)]);
  } else {
    add([0]);
    add([-1]);
  }
  add(items);
  add([...items].reverse());
  for (const x of items) {
    add([x, x]);
    if (Array.isArray(x)) add([x, [...x].reverse()]);
  }
  for (const x of items) for (const y of items) add([x, y]);
  return [...cases.values()].sort((a, b) => a.length - b.length);
}
const answer = (x) => typeof x === "boolean" || (Number.isSafeInteger(x) && !Object.is(x, -0));
function answers(v, spec) {
  return (
    Array.isArray(v) &&
    v.length > 0 &&
    v.length === casesFor(spec).length + Math.min(2, spec.items.length) &&
    v.some((x) => x !== null) &&
    [...v].every((x) => x === null || answer(x))
  );
}
function profileReceipt(v) {
  return Array.isArray(v) && (v.length === 0 || (v.length === 2 && answer(v[0]) &&
    Number.isSafeInteger(v[1]) && v[1] > 0 && v[1] <= 1000000000));
}
const runner = String.raw`import copy
import importlib
import json
import os
import pathlib
import signal
import sys
import time


class BudgetReached(BaseException):
    pass


def profile(fn, row, extra, unchanged, baseline):
    # Only the function itself is on the clock. New lists for each call.
    # Bound the optional measurement independently of the outer shell limit.
    def expire(*args):
        raise BudgetReached()

    def shift(x, d):
        if type(x) is tuple:
            return tuple(shift(y, d) for y in x)
        return min(1000000, x + d)

    if signal.getsignal(signal.SIGALRM) != signal.SIG_DFL or any(signal.getitimer(signal.ITIMER_REAL)):
        return []
    data = [shift(row[i % len(row)], i // len(row)) for i in range(128)]
    times = []
    previous = baseline[0] if baseline else None
    signal.signal(signal.SIGALRM, expire)
    try:
        signal.setitimer(signal.ITIMER_REAL, 0.25)
        for i in range(6):
            items = list(data)
            start = time.perf_counter_ns()
            try:
                value = fn(items, *extra)
            except Exception:
                if not baseline and i == 0:
                    return []
                raise AssertionError("New exception on the timing input") from None
            ns = time.perf_counter_ns() - start
            if not unchanged(items, data):
                raise AssertionError("Timing input mutated")
            if type(value) not in (int, bool) or abs(value) > 9007199254740991:
                raise TypeError("Expected a small integer or boolean on the timing input")
            if previous is not None and (type(value) is not type(previous) or value != previous):
                raise AssertionError(f"Timing input mismatch. Expected {previous!r}, got {value!r}")
            previous = value
            if i:
                times.append(ns)
        median = sorted(times)[2]
        return [value, median] if median > 0 else []
    except BudgetReached:
        return []
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, signal.SIG_DFL)


def run():
    spec = json.loads(sys.argv[1])
    reference = json.loads(sys.argv[3])
    expected, baseline = reference if reference else (None, None)
    file = pathlib.Path.cwd() / spec["file"]
    if file.is_symlink() or not file.is_file() or file.stat().st_size > 262144:
        raise ValueError("unsupported file")
    sys.pycache_prefix = os.devnull
    sys.path.insert(0, str(file.parent))
    mod = importlib.import_module(file.stem)
    if getattr(mod, "__file__", None) != str(file):
        raise ValueError("wrong module")
    fn = getattr(mod, spec["function"])
    def convert(items):
        return [tuple(x) if type(x) is list else x for x in items]

    row = convert(spec["items"])
    cases = [convert(items) for items in json.loads(sys.argv[2])]
    lists = len(cases)
    if len(row) > 1:
        cases.append(row[:1])
    cases.append(row)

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
    changes = {}
    for i, items in enumerate(cases):
        if expected and expected[i] is None:
            out.append(None)
            continue
        sample = copy.deepcopy(items)
        label = repr(items) if i < lists else f"iter({items!r})"
        try:
            v = fn(sample if i < lists else iter(sample), *spec.get("extra", []))
        except Exception:
            if expected:
                raise AssertionError(f"New exception on {label}") from None
            out.append(None)
            continue
        if not unchanged(sample, items):
            raise AssertionError(f"Input mutated on {items!r}")
        if type(v) not in (int, bool) or abs(v) > 9007199254740991:
            raise TypeError("expected a small integer or boolean")
        if expected and (type(expected[i]) is not type(v) or expected[i] != v):
            kind = "list" if i < lists else "iterator"
            changes.setdefault(kind, f"{label}. Original {expected[i]!r}, edited {v!r}.")
        out.append(v)
    if changes:
        details = ["First mismatch on " + "\nAlso mismatched on ".join(changes.values())]
        if "list" in changes:
            details.append("Keep the faster algorithm. Check which individual inputs were excluded "
                           "by the original predicate before updating shared state.")
        elif any(x is not None for x in expected[:lists]):
            details.append("All accepted list samples still pass. Keep that path unchanged.")
        if "iterator" in changes:
            details.append("Handle one-shot input separately. Consider keeping the original "
                           "implementation as a fallback when iter(items) is items. "
                           "Copying the iterator into a list changes its behavior.")
        raise AssertionError("\n".join(details))
    n = len(out) - out.count(None)
    if not n:
        raise ValueError("no accepted calls")
    measured = profile(fn, row, spec.get("extra", []), unchanged, baseline) if baseline != [] else []
    if baseline and not measured:
        raise AssertionError("Could not verify the timing input within the probe budget")
    if not expected:
        print("Original samples " + json.dumps(out, separators=(",", ":")))
        print("Profile " + json.dumps(measured, separators=(",", ":")))
        return
    print(f"Matched {n} sampled results. Skipped {len(out) - n} original exceptions.")
    if measured:
        old, new = baseline[1], measured[1]
        print(f"Same result on 128 items. Median of 5 calls: original {old} ns, edited {new} ns. "
              f"Original/edited time {old / new:.2f}x on this sample only.")
    else:
        print("Timing skipped. No usable baseline.")


try:
    run()
except SystemExit as err:
    raise RuntimeError("module exited early") from err`;
const prefix = "python3 -I -B -c '" + runner.replaceAll("'", "'\\''") + "' '";
function command(spec, expected = null, baseline) {
  if (!valid(spec) || (expected !== null && !answers(expected, spec))) return null;
  if (expected !== null ? !profileReceipt(baseline) : baseline !== undefined) return null;
  const data = JSON.stringify({
    file: spec.file,
    function: spec.function,
    items: spec.items,
    extra: spec.extra,
  });
  // Numeric inputs and simple identifiers only. Never accept shell fragments.
  const results = JSON.stringify(expected === null ? null : [expected, baseline]);
  if (!/^[0-9A-Za-z_.,:{}"\[\]-]+$/.test(data) || !/^[0-9a-z,\[\]-]+$/.test(results)) return null;
  const cases = JSON.stringify(casesFor(spec));
  if (!/^[0-9,\[\]-]+$/.test(cases)) return null;
  return prefix + data + "' '" + cases + "' '" + results + "'";
}
export function sampleCommand(name, args, stage) {
  if (!stage || stage.name !== name || !args || typeof args !== "object" || Array.isArray(args)) return null;
  if (name === recordCalls) return command(args);
  if (name !== compareCalls || Object.keys(args).length || !Array.isArray(stage.expected)) return null;
  return command(stage.spec, stage.expected, stage.baseline);
}
// The original native tool call, not text in a file or a shell result,
// requests a paired comparison. The ordinary shell still executes it.
export function requestedPair(history, action) {
  if (!history?.size || action?.a !== "shell") return false;
  const last = [...history.values()].at(-1);
  const calls = last?.message?.tool_calls;
  return last?.action === JSON.stringify(action) && calls?.length === 1 &&
    calls[0]?.function?.name === recordCalls;
}
export function pairedCommand(saved, turn, executor) {
  if (!saved || executor?.shellSandbox !== "docker" || executor.shellNetwork !== false ||
      turn?.editApplied !== true || !["write_file", "replace", "edit_lines"].includes(turn.action?.a) ||
      turn.action.p !== saved.spec?.file) return null;
  return sampleCommand(compareCalls, {}, saved);
}
// Remove only a byte-for-byte match of our own built-in runner. Do this
// before clipping. The complete command remains in the execution receipt.
export function sampleName(c) {
  if (typeof c !== "string" || !c.startsWith(prefix)) return null;
  try {
    const fields = c.slice(prefix.length, -1).split("' '");
    if (fields.length !== 3) return null;
    const spec = JSON.parse(fields[0]), values = JSON.parse(fields[2]);
    const [expected, baseline] = values ?? [null];
    if (command(spec, expected, baseline) !== c) return null;
    return values === null ? recordCalls : compareCalls;
  } catch {
    return null;
  }
}
export function compactSampleEcho(c, text) {
  const name = sampleName(c);
  return name && text.startsWith("$ " + c + "\n") ? "$ " + name + text.slice(c.length + 2) : text;
}

// Report only observed answers. A list and an iterator over the same
// values can produce distinct results if a function makes multiple passes.
export function sampleHint({ spec, expected, baseline }) {
  const cases = casesFor(spec), x = spec.items[0];
  const value = (v) => typeof v === "boolean" ? v ? "True" : "False" : String(v);
  const item = (v) => Array.isArray(v) ? "(" + v.join(",") + (v.length === 1 ? "," : "") + ")" : value(v);
  const list = (xs) => "[" + xs.map(item).join(",") + "]";
  const samples = new Map(cases.map((xs, i) => [list(xs), expected[i]]));
  const calls = new Set();
  function show(xs) {
    const key = list(xs);
    if (answer(samples.get(key))) calls.add(key + " -> " + value(samples.get(key)));
  }
  show([]);
  show([x]);
  if (Array.isArray(x)) {
    const reversed = [...x].reverse();
    show([reversed]);
    show([x.map(() => x[0])]);
    show([x, reversed]);
  } else {
    show([0]);
    show([-1]);
  }
  show([x, x]);
  let traversal = false;
  const iterators = spec.items.length > 1 ? [[x], spec.items] : [spec.items];
  for (const [i, xs] of iterators.entries()) {
    const key = list(xs), result = expected[cases.length + i];
    if (!answer(result) || !answer(samples.get(key)) || result === samples.get(key)) continue;
    show(xs);
    calls.add("iter(" + key + ") -> " + value(result));
    traversal = true;
  }
  const notes = [];
  if (calls.size) notes.push("Original Python results (first argument): " + [...calls].join(", ") + ".");
  if (traversal) notes.push("A one-shot iterator behaved differently. Keep the original implementation as a fallback for one-shot inputs (iter(items) is items). Optimize reusable sequences separately, preserving the original filter conditions before updating any state.");
  if (baseline.length) notes.push("The 128-item comparison includes timings. Edit next and check the comparison before finishing.");
  return notes.length ? "\n[verification] " + notes.join(" ") : "";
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
    const spec = JSON.parse(c.slice(prefix.length, c.indexOf("' '", prefix.length)));
    if (command(spec) !== c || typeof execution.stdout !== "string" || execution.stdout.length > 560)
      return null;
    const m = /^Original samples (\[[^\n]+\])\nProfile (\[[^\n]*\])\n?$/.exec(execution.stdout);
    if (!m) return null;
    const expected = JSON.parse(m[1]), baseline = JSON.parse(m[2]);
    if (!answers(expected, spec) || JSON.stringify(expected) !== m[1]) return null;
    if (!profileReceipt(baseline) || JSON.stringify(baseline) !== m[2]) return null;
    return { name: compareCalls, spec, expected, baseline };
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
