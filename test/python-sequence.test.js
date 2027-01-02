import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  compareCalls,
  compactSampleEcho,
  pairedCommand,
  recordCalls,
  requestedPair,
  sampleHint,
  sampleCommand,
  sampleStage,
  savedSample,
} from "../src/logic/python-call-samples.js";
import { qwen4ToolAction, qwen4Tools } from "../src/qwen4-tools.js";
import { parseAction } from "../src/actions.js";

const env = { shellSandbox: "docker", shellNetwork: false, realWorkspace: "/work" };
const request = "Optimize changes.py and keep identical results for all inputs. Verify with Python.";
const stage = { name: recordCalls };
const spec = {
  file: "changes.py",
  function: "raises",
  items: [
    [2, 6],
    [3, 8],
  ],
};
const reference = {
  name: compareCalls, spec,
  expected: [0, 1, 0, 1, 0, 0, 0, 2, 2, 2, 1, 2, 1, 1, 2],
  baseline: [],
};
const snap = sampleCommand(recordCalls, spec, stage);
const original = "Original samples " + JSON.stringify(reference.expected) + "\n";
const output = original + "Profile []\n";
const receipt = { command: snap, exitCode: 0, sandbox: "docker:python", cwd: "/work", stdout: output };

test("offer samples only before an edit with offline Python checks explicitly requested", () => {
  assert.deepEqual(sampleStage(request, [], env), stage);
  for (const other of [
    null,
    request + "x".repeat(12000),
    "Review this Python function.",
    "Make it faster.",
    "Optimize a.py and verify with Python.",
    "Make it faster with the same behavior.",
    request + " Avoid running scripts.",
    request + " No shell commands.",
    "Never test with Python. " + request,
  ]) {
    assert.equal(sampleStage(other, [], env), null, other);
  }
  for (const alt of [{ shellSandbox: "host" }, { shellNetwork: undefined }, { shellNetwork: true }]) {
    assert.equal(sampleStage(request, [], { ...env, ...alt }), null);
  }
  assert.equal(sampleStage(request, [], env, { resumed: true }), null);
  assert.equal(sampleStage(request, [], env, { edited: true }), null);
  assert.equal(sampleStage(request, [], env, { saved: reference }), null);
  assert.deepEqual(sampleStage(request, [], env, { edited: true, saved: reference }), reference);
  const history = [{ action: { a: "replace", p: "changes.py" }, editApplied: true }];
  assert.deepEqual(sampleStage(request, history, env, { saved: reference }), reference);
  assert.equal(sampleStage(request, history, env), null);
});

test("only the recorded native request pairs an applied edit of the original file", () => {
  const action = { a: "shell", c: snap };
  const call = { function: { name: recordCalls } };
  const request = { message: { tool_calls: [call] }, action: JSON.stringify(action) };
  const history = new Map([["id", request]]);
  assert.ok(requestedPair(history, action));
  assert.equal(requestedPair(history, { ...action, c: snap + " " }), false);
  assert.equal(requestedPair(undefined, action), false);
  for (const calls of [[], [call, call], [{ function: { name: "shell" } }]]) {
    history.set("next", { ...request, message: { tool_calls: calls } });
    assert.equal(requestedPair(history, action), false);
  }
  const edit = { editApplied: true, action: { a: "replace", p: spec.file } };
  const cmd = sampleCommand(compareCalls, {}, reference);
  assert.equal(pairedCommand(reference, edit, env), cmd);
  assert.equal(pairedCommand(null, edit, env), null);
  assert.equal(pairedCommand(reference, { ...edit, editApplied: false }, env), null);
  for (const other of [{ a: "write_file", p: "other.py" }, { a: "shell", c: cmd }, { a: "delete_file", p: spec.file }]) {
    assert.equal(pairedCommand(reference, { ...edit, action: other }, env), null);
  }
  for (const alt of [{ shellSandbox: "host" }, { shellNetwork: undefined }, { shellNetwork: true }]) {
    assert.equal(pairedCommand(reference, edit, { ...env, ...alt }), null);
  }
});

test("accept a single, successful receipt from this workspace only", () => {
  assert.deepEqual(savedSample(receipt, env), reference);
  for (const delta of [
    { cwd: "/other" },
    { command: snap + " " },
    { exitCode: 1 },
    { sandbox: "other" },
    { interrupted: true },
    { signal: 15 },
    { blocked: true },
    { timedOut: true },
    { error: true },
    { stderr: "warning" },
    { bufferExceeded: true },
  ])
    assert.equal(savedSample({ ...receipt, ...delta }, env), null);
  for (const text of [
    output + output,
    "Original samples []",
    "Original samples [null]",
    "Original samples [0,1.5]",
    "Original samples [10000000000000000]",
    "Original samples [3,-0]",
    'Original samples ["none"]',
    "Original samples [" + "4,".repeat(26) + "4]\nProfile []",
    "not a receipt\n" + output,
    output + "extra",
    null,
  ]) {
    assert.equal(savedSample({ ...receipt, stdout: text }, env), null);
  }
  assert.equal(savedSample(receipt, { ...env, shellNetwork: true }), null);
  assert.equal(savedSample(receipt, { ...env, shellSandbox: "host" }), null);
});

test("reject unexpected arguments, paths, shape changes and unbounded inputs", () => {
  const check = (x) => assert.equal(sampleCommand(recordCalls, { ...spec, ...x }, stage), null);
  for (const file of [
    "../fees.py",
    "../other/fees.py",
    "main.py\n",
    "client/vendor.py",
    "/tmp/test.py",
    "config.json",
    "two words.py",
    "x".repeat(65) + ".py",
    "_private.py",
  ])
    check({ file });
  for (const fn of ["", "quotes.get", "build()", "__dict__", "other\n", null]) check({ function: fn });
  for (const items of [
    [null],
    [1.9],
    [1, 2, 3, 4, 5],
    [],
    [[], []],
    [true],
    [2, [2]],
    [[2], [2, 3]],
    ["11"],
    [[-0]],
    [[1000001]],
    [[1, 2, 3, 4, 5]],
    [[{}]],
    Array(3),
  ])
    check({ items });
  for (const extra of [true, Array(1), [1, 2, 3], [1, "a"], [[1]]]) check({ extra });
  check({ source: "import os" });
  assert.equal(sampleCommand(compareCalls, { expected: [2] }, reference), null);
  assert.equal(sampleCommand(compareCalls, {}, { ...reference, expected: ["0"] }), null);
});

test("preserve shell checks for a single valid call in the correct stage", () => {
  const send = (...tool_calls) => ({ choices: [{ message: { tool_calls }, finish_reason: "tool_calls" }] });
  for (const [pending, args] of [
    [stage, spec],
    [reference, {}],
  ]) {
    const tool = pending.name,
      call = { function: { name: tool, arguments: JSON.stringify(args) } };
    const verbs = ["shell", tool];
    assert.deepEqual(qwen4Tools([tool]), []);
    assert.equal(qwen4Tools(verbs).at(-1).function.name, tool);
    const act = (calls, allowed = verbs, current = pending) =>
      qwen4ToolAction(send(...calls), allowed, false, null, null, current);
    const a = parseAction(act([call])).action;
    assert.equal(a.a, "shell");
    assert.equal(a.c, sampleCommand(tool, args, pending));
    assert.equal(act([call, call]), "");
    assert.equal(act([call], [tool]), "");
    assert.equal(act([call], ["shell"]), "");
    assert.equal(act([call], verbs, null), "");
    assert.equal(act([call], verbs, pending === stage ? reference : stage), "");
  }
});

const skip = spawnSync("python3", ["-V"]).status !== 0 || process.platform === "win32";
function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "sample-check-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const save = (s) => fs.writeFileSync(path.join(cwd, "changes.py"), s);
  const run = (c) => spawnSync("/bin/sh", ["-c", c], { cwd, encoding: "utf8", timeout: 7000 });
  return { save, run, cwd };
}
test("display the smallest changed input and permit a correction", { skip }, (t) => {
  const { run, save } = fixture(t);
  save("def raises(rows): return sum(1 for a,b in rows if a<b)");
  const old = run(snap);
  assert.equal(old.status, 0, old.stderr);
  const stage = savedSample({ ...receipt, stdout: old.stdout }, env);
  const cmd = sampleCommand(compareCalls, {}, stage);
  save("def raises(rows): return sum(a!=b for a,b in rows)");
  const bad = run(cmd);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /First mismatch on \[\(6, 2\)\]. Original 0, edited 1/);
  save("def raises(rows): return sum(a<b for a,b in rows)");
  const corrected = run(cmd);
  assert.equal(corrected.status, 0, corrected.stderr);
  assert.match(corrected.stdout, /Matched \d+ sampled results. Skipped 0/);
});

test(
  "distinguish bool and int, preserve exceptions as skipped cases, and handle a trailing argument",
  { skip },
  (t) => {
    const { run, save } = fixture(t);
    const c = sampleCommand(recordCalls, { ...spec, items: [4, 9], extra: [5] }, stage);
    save("def raises(scores,t): return scores[0]>t");
    const o = run(c);
    assert.equal(o.status, 0, o.stderr);
    const cmd = sampleCommand(
      compareCalls,
      {},
      savedSample({ ...receipt, command: c, stdout: o.stdout }, env),
    );
    assert.match(run(cmd).stdout, /Skipped 3/);
    save("def raises(scores,t): return int(scores[0]>t)");
    assert.match(run(cmd).stderr, /First mismatch/);
    save("def raises(scores,t): raise LookupError()");
    assert.match(run(cmd).stderr, /New exception/);
    save("def raises(scores,t): scores.append(t);return True");
    assert.match(run(cmd).stderr, /Input mutated/);
    save("def raises(scores,t): return 'value'");
    assert.match(run(cmd).stderr, /expected a small integer/);
  },
);
test("reject early termination in the module and unexpected paths", { skip }, (t) => {
  const { cwd, run, save } = fixture(t);
  save("raise SystemExit(0)");
  assert.notEqual(run(snap).status, 0);
  fs.renameSync(path.join(cwd, "changes.py"), path.join(cwd, "real.py"));
  fs.symlinkSync("real.py", path.join(cwd, "changes.py"));
  assert.match(run(snap).stderr, /unsupported file/);
});

test("include zero, sign and equality boundaries even if all sample values are positive", { skip }, (t) => {
  const { run, save } = fixture(t);
  const probes = [
    [[2, 3, 4], "sum(x >= 0 for x in data)", "sum(x > 0 for x in data)", "[0]"],
    [[2, 3, 4], "min(data, default=0)", "max(0, min(data, default=0))", "[-1]"],
    [
      [
        [2, 3],
        [3, 9],
      ],
      "sum(x < y for x,y in data)",
      "sum(x <= y for x,y in data)",
      "[(2, 2)]",
    ],
  ];
  for (const [items, original, mutated, witness] of probes) {
    const record = sampleCommand(recordCalls, { ...spec, items }, stage);
    save("def raises(data): return " + original);
    const before = run(record);
    assert.equal(before.status, 0, before.stderr);
    const reference = savedSample({ ...receipt, command: record, stdout: before.stdout }, env);
    const compare = sampleCommand(compareCalls, {}, reference);
    const passed = run(compare);
    assert.equal(passed.status, 0, passed.stderr);
    save("def raises(data): return " + mutated);
    const after = run(compare);
    assert.notEqual(after.status, 0);
    assert.ok(after.stderr.includes("First mismatch on " + witness), after.stderr);
  }
});

test("a replacement with Python's equal-but-different bool type is an input mutation", { skip }, (t) => {
  const { run, save } = fixture(t);
  save("def raises(data):\n    if data: data[0] = True\n    return len(data)\n");
  const response = run(sampleCommand(recordCalls, { ...spec, items: [1] }, stage));
  assert.notEqual(response.status, 0);
  assert.match(response.stderr, /Input mutated/);
});

test("one-shot samples expose a changed second pass without changing list coverage", { skip }, (t) => {
  const { run, save } = fixture(t);
  const args = { ...spec, items: [1, 3, 5, 9], extra: [2] };
  const before = "def raises(xs, threshold):\n    values = set(xs)\n    return sum(x > threshold for x in xs)\n";
  save(before);
  function capture(probe) {
    const command = sampleCommand(recordCalls, probe, stage);
    const output = run(command);
    assert.equal(output.status, 0, output.stderr);
    const saved = savedSample({ ...receipt, command, stdout: output.stdout }, env);
    assert.ok(saved);
    return saved;
  }
  const both = capture(args);
  assert.deepEqual(both.expected.slice(-2), [0, 0]);
  const compare = sampleCommand(compareCalls, {}, both);
  assert.equal(run(compare).status, 0);
  save("def raises(xs, threshold): return sum(x > threshold for x in xs)");
  const mismatch = run(compare);
  assert.notEqual(mismatch.status, 0);
  assert.match(mismatch.stderr, /First mismatch on iter\(\[1, 3, 5, 9\]\). Original 0, edited 3/);
  assert.match(mismatch.stderr, /All accepted list samples still pass/);
  assert.match(mismatch.stderr, /iter\(items\) is items/);
  save(before);
  assert.equal(run(compare).status, 0);
});

test("a singleton iterator is tried once and rejected originals stay skipped", { skip }, (t) => {
  const { run, save } = fixture(t);
  const args = { ...spec, items: [[2, 6]] };
  save("def raises(xs): return len(xs)");
  function capture(v) {
    const command = sampleCommand(recordCalls, v, stage);
    const result = run(command);
    assert.equal(result.status, 0, result.stderr);
    return savedSample({ ...receipt, command, stdout: result.stdout }, env);
  }
  const both = capture(args);
  assert.equal(both.expected.at(-1), null);
  assert.match(run(sampleCommand(compareCalls, {}, both)).stdout, /Skipped 1/);
  save("def raises(xs): return sum(1 for x in xs)");
  const supported = capture(args);
  assert.equal(supported.expected.at(-1), 1);
  save("def raises(xs): return len(xs)");
  assert.match(run(sampleCommand(compareCalls, {}, supported)).stderr, /New exception on iter/);
});

test("probe options and counts cannot be overridden by the caller", () => {
  assert.equal(sampleCommand(recordCalls, { ...spec, iterators: false }, stage), null);
  assert.equal(sampleCommand(compareCalls, { iterators: true }, reference), null);
  assert.equal(sampleCommand(compareCalls, {}, { ...reference, expected: Array(27).fill(1) }), null);
  assert.equal(sampleCommand(compareCalls, {}, { ...reference, spec: { iterators: true } }), null);
});

const timed = { ...spec, items: [1, 3, 4], extra: [1] };
const timedCommand = sampleCommand(recordCalls, timed, stage);
test("the model sees one-shot differences before editing, without turning skips into evidence", () => {
  const probe = { ...reference, expected: [...reference.expected.slice(0, -2), 0, 0] };
  assert.match(sampleHint(probe), /iter\(\[\(2,6\)\]\) -> 0/);
  assert.match(sampleHint(probe), /one-shot iterator/);
  const skipped = { ...reference, expected: [...reference.expected.slice(0, -2), null, null] };
  assert.doesNotMatch(sampleHint(skipped), /iter\(|one-shot/);
  assert.doesNotMatch(sampleHint(reference), /iter\(|one-shot/);
  assert.match(sampleHint(reference), /\[\(2,6\),\(6,2\)\] -> 1/);
  assert.match(sampleHint({ ...probe, baseline: [3, 500] }), /128-item comparison/);
});

test("report different list and iterator failures on the same run", { skip }, (t) => {
  const { run, save } = fixture(t);
  save("def raises(xs):\n    seen = set(xs)\n    return sum(a < b for a,b in xs)\n");
  const before = run(snap);
  const record = savedSample({ ...receipt, stdout: before.stdout }, env);
  assert.match(sampleHint(record), /iter\(\[\(2,6\)\]\) -> 0/);
  save("def raises(xs): return sum(a != b for a,b in xs)");
  const result = run(sampleCommand(compareCalls, {}, record));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /First mismatch on \[\(6, 2\)\]/);
  assert.match(result.stderr, /Also mismatched on iter\(\[\(2, 6\)\]\)/);
  assert.doesNotMatch(result.stderr, /All accepted list samples still pass/);
  assert.doesNotMatch(result.stdout, /Matched|Original\/edited time/);
});

test("remove only a reproducible sample command and retain every byte of the result", () => {
  const result = "\ncwd: /work\nsandbox: docker\nexit 1\n[stderr]\nAssertionError: outputs differ";
  const after = sampleCommand(compareCalls, {}, { ...reference, baseline: [3, 200] });
  for (const [c, label] of [[timedCommand, recordCalls], [after, compareCalls]]) {
    const text = "$ " + c + result;
    assert.equal(compactSampleEcho(c, text), "$ " + label + result);
    assert.equal(compactSampleEcho(c, text.replace("import copy", "import other")), text.replace("import copy", "import other"));
    for (const other of [c + " || true", c + " ", c.replace("import copy", "import other"), "ls", c.slice(0, -1)]) {
      const raw = "$ " + other + result;
      assert.equal(compactSampleEcho(other, raw), raw);
    }
  }
});
function timingRecord(stdout) {
  return savedSample({ ...receipt, command: timedCommand, stdout }, env);
}

test("paired timing uses the same data and verifies every result before reporting", { skip }, (t) => {
  const { run, save } = fixture(t);
  save("def raises(xs, bias): return sum(xs) + bias");
  const before = run(timedCommand);
  assert.equal(before.status, 0, before.stderr);
  const record = timingRecord(before.stdout);
  assert.ok(record.baseline[1] > 0);
  const data = Array.from({ length: 128 }, (_, i) => timed.items[i % 3] + Math.floor(i / 3));
  assert.equal(record.baseline[0], data.reduce((a, b) => a + b, 1));
  const cmd = sampleCommand(compareCalls, {}, record);
  const compared = run(cmd);
  assert.equal(compared.status, 0, compared.stderr);
  const m = /Median of 5 calls: original (\d+) ns, edited (\d+) ns\. Original\/edited time ([\d.]+)x/.exec(
    compared.stdout,
  );
  assert.ok(m, compared.stdout);
  assert.equal(Number(m[1]), record.baseline[1]);
  assert.ok(Math.abs(Number(m[3]) - Number(m[1]) / Number(m[2])) <= 0.00501);
  for (const [change, failure] of [
    ["return 0", /Timing input mismatch/],
    ["return False", /Timing input mismatch/],
    ["xs.clear()", /Timing input mutated/],
    ["raise ValueError()", /New exception on the timing input/],
    ["import time; time.sleep(2)", /probe budget/],
  ]) {
    save(`def raises(xs, bias):\n    if isinstance(xs, list) and len(xs) == 128: ${change}\n    return sum(xs) + bias`);
    const bad = run(cmd);
    assert.notEqual(bad.status, 0, change);
    assert.match(bad.stderr, failure);
    assert.doesNotMatch(bad.stdout, /Original\/edited time|Matched/);
  }
});

test("optional timing skips unsupported or slow baselines and never manufactures a speedup", { skip }, (t) => {
  const { run, save } = fixture(t);
  for (const action of ["raise ValueError()", "import time; time.sleep(2)"]) {
    save(`def raises(xs, bias):\n    if isinstance(xs, list) and len(xs) > 10: ${action}\n    return sum(xs)`);
    const before = run(timedCommand);
    assert.equal(before.status, 0, before.stderr);
    const record = timingRecord(before.stdout);
    assert.deepEqual(record.baseline, []);
    save("def raises(xs, bias): return sum(xs)");
    const compared = run(sampleCommand(compareCalls, {}, record));
    assert.equal(compared.status, 0, compared.stderr);
    assert.match(compared.stdout, /Matched [0-9]+ sampled results[\s\S]+Timing skipped/);
    assert.doesNotMatch(compared.stdout, /Original\/edited time/);
  }
});

test("timing metadata is bounded and accepted only from the capture command", () => {
  for (const profile of ["true", null, 1, {}, [true]]) {
    assert.equal(sampleCommand(recordCalls, { ...spec, profile }, stage), null);
  }
  const raw = "Original samples " + JSON.stringify(Array(19).fill(1)) + "\n";
  const ok = raw + "Profile [0,900]\n";
  const stage2 = timingRecord(ok);
  assert.deepEqual(stage2.baseline, [0, 900]);
  assert.equal(timingRecord(raw), null);
  assert.equal(sampleCommand(compareCalls, { profile: true }, stage2), null);
  assert.equal(sampleCommand(compareCalls, {}, { ...stage2, baseline: undefined }), null);
  for (const bad of [[0], [0, 0], [0, -2], [0, 1e10], [0, 1.5], [null, 2], ["0", 1], [1, 2, 3]]) {
    assert.equal(timingRecord(raw + "Profile " + JSON.stringify(bad)), null);
    assert.equal(sampleCommand(compareCalls, {}, { ...stage2, baseline: bad }), null);
  }
  for (const extra of ["Profile [0,900]\n", "echo text", " "]) assert.equal(timingRecord(ok + extra), null);
});

test("avoid sample imports and runs when the user restricts the check", () => {
  for (const note of [
    "Skip execution.",
    "Don't import the module.",
    "No importing modules.",
    "Never run Python here.",
    "Only review this, without executing it.",
    "No Python processes.",
    "Do not benchmark it.",
  ]) {
    assert.equal(sampleStage(request + " " + note, [], env), null, note);
  }
});
