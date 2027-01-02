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
        iterators: {
          type: "boolean",
          description: "True for an iterable input. False if the input must be a list or needs indexing.",
        },
        profile: {
          type: "boolean",
          description: "True for paired timing on 128 items. False if repeating the rows with small integer offsets is unsafe.",
        },
      }
    : {};
  return {
    type: "function",
    function: {
      name,
      description: before
        ? "Before editing, import the original function in the offline shell. Record results on short inputs including empty, repeated, reordered, tied, zero or negative data. Use only a pure function safe to call on these variations."
        : "Run the edited function in Python on the accepted samples. Report a mismatch or the matched count and any paired timing. Also run required suites.",
      parameters: {
        type: "object",
        properties,
        required: before ? ["file", "function", "items", "profile", "iterators"] : [],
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
    Object.keys(spec).some((k) => !["file", "function", "items", "extra", "iterators", "profile"].includes(k)) ||
    !["file", "function", "items"].every((k) => Object.hasOwn(spec, k))
  )
    return false;
  if (
    typeof spec.file !== "string" ||
    !/^[A-Za-z]\w{0,63}\.py$/.test(spec.file) ||
    typeof spec.function !== "string" ||
    !/^[A-Za-z]\w{0,63}$/.test(spec.function) ||
    ("extra" in spec && !ints(spec.extra, 2)) ||
    ("iterators" in spec && typeof spec.iterators !== "boolean") ||
    ("profile" in spec && typeof spec.profile !== "boolean")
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
const answer = (x) => typeof x === "boolean" || (Number.isSafeInteger(x) && !Object.is(x, -0));
function answers(v, spec) {
  return (
    Array.isArray(v) &&
    v.length > 0 &&
    v.length <= 24 + (spec?.iterators ? Math.min(2, spec.items.length) : 0) &&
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
    expected = json.loads(sys.argv[2])
    baseline = None
    if expected and spec.get("profile"):
        expected, baseline = expected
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
    # An iterable that is exhausted by a first pass can behave differently
    # from the same values in a list. Keep all the original list samples.
    lists = len(cases)
    if spec.get("iterators"):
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
            raise AssertionError(
                f"First mismatch on {label}. Original {expected[i]!r}, edited {v!r}."
            )
        out.append(v)
    n = len(out) - out.count(None)
    if not n:
        raise ValueError("no accepted calls")
    measured = None
    if spec.get("profile"):
        measured = profile(fn, row, spec.get("extra", []), unchanged, baseline) if baseline != [] else []
        if baseline and not measured:
            raise AssertionError("Could not verify the timing input within the probe budget")
    print(
        f"Matched {n} sampled results. Skipped {len(out) - n} original exceptions."
        if expected
        else "Original samples " + json.dumps(out, separators=(",", ":"))
    )
    if measured is not None:
        if not expected:
            print("Profile " + json.dumps(measured, separators=(",", ":")))
        elif measured:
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
  const timed = expected !== null && spec.profile === true;
  if (timed ? !profileReceipt(baseline) : baseline !== undefined) return null;
  const data = JSON.stringify({
    file: spec.file,
    function: spec.function,
    items: spec.items,
    extra: spec.extra,
    iterators: spec.iterators,
    profile: spec.profile,
  });
  // Numeric inputs and simple identifiers only. Never accept shell fragments.
  const results = JSON.stringify(timed ? [expected, baseline] : expected);
  if (!/^[0-9A-Za-z_.,:{}"\[\]-]+$/.test(data) || !/^[0-9a-z,\[\]-]+$/.test(results)) return null;
  return prefix + data + "' '" + results + "'";
}
export function sampleCommand(name, args, stage) {
  if (!stage || stage.name !== name || !args || typeof args !== "object" || Array.isArray(args)) return null;
  if (name === recordCalls) return command(args);
  if (name !== compareCalls || Object.keys(args).length || !Array.isArray(stage.expected)) return null;
  return command(stage.spec, stage.expected, stage.baseline);
}
// Remove only a byte-for-byte match of our own built-in runner. Do this
// before clipping. The complete command remains in the execution receipt.
export function compactSampleEcho(c, text) {
  if (typeof c !== "string" || !c.startsWith(prefix) || !text.startsWith("$ " + c + "\n")) return text;
  try {
    const fields = c.slice(prefix.length, -1).split("' '");
    if (fields.length !== 2) return text;
    const spec = JSON.parse(fields[0]), values = JSON.parse(fields[1]);
    const [expected, baseline] = spec.profile && values !== null ? values : [values];
    if (command(spec, expected, baseline) !== c) return text;
    return "$ " + (values === null ? recordCalls : compareCalls) + text.slice(c.length + 2);
  } catch {
    return text;
  }
}

// Give the agent a concrete observation before it rewrites the function.
// The first two list cases are [] and [first]. Iterator cases are appended.
export function sampleHint({ spec, expected, baseline }) {
  const notes = [];
  if (spec.iterators) {
    const list = expected[1];
    const iterator = expected.at(spec.items.length === 1 ? -1 : -2);
    if (answer(list) && answer(iterator) && list !== iterator) {
      notes.push(`The original returns ${list} for the first item in a list but ${iterator} for an iterator over that same item. Preserve the original passes over the input. Converting an iterator to a list can change the answer.`);
    }
  }
  if (baseline?.length) notes.push("Recorded a 128-item baseline. The comparison will run and time the edited function on that same input.");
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
    const spec = JSON.parse(c.slice(prefix.length, -8));
    if (command(spec) !== c || typeof execution.stdout !== "string" || execution.stdout.length > 560)
      return null;
    const m = /^Original samples (\[[^\n]+\])(?:\nProfile (\[[^\n]*\]))?\n?$/.exec(execution.stdout);
    const expected = m && JSON.parse(m[1]);
    if (!answers(expected, spec) || JSON.stringify(expected) !== m[1]) return null;
    if (spec.profile) {
      const baseline = JSON.parse(m[2]);
      if (!profileReceipt(baseline) || JSON.stringify(baseline) !== m[2]) return null;
      return { name: compareCalls, spec, expected, baseline };
    }
    if (m[2]) return null;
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
