import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pythonExampleCommand, pythonExamplePaths } from "../src/logic/python-examples.js";
import { qwen4ToolAction, qwen4Tools } from "../src/qwen4-tools.js";
import { parseAction } from "../src/actions.js";

const edits = [
  { action: { a: "replace", p: "unit.py" }, editApplied: true },
  { action: { a: "write_file", p: "ignore.py" }, editApplied: false },
  { action: { a: "patch", edits: [{ p: "more/ops.py" }, { p: "unit.py" }] }, editApplied: true },
];
const env = { shellSandbox: "docker", shellNetwork: false };
const request = "Correct the Python modules and check their docstring examples.";
const tool = "check_python_examples";
const makeCall = (args = {}) => ({ function: { name: tool, arguments: JSON.stringify(args) } });
const send = (...calls) => ({ choices: [{ message: { tool_calls: calls } }] });

test("the check is scoped to edited Python sources in an offline sandbox", () => {
  assert.deepEqual(pythonExamplePaths(request, edits, env), ["unit.py", "more/ops.py"]);
  for (const options of [{}, { ...env, shellNetwork: true }, { ...env, shellSandbox: "host" }])
    assert.equal(pythonExamplePaths(request, edits, options), null);
  assert.equal(pythonExamplePaths("Explain the change", edits, env), null);
  assert.equal(pythonExamplePaths(request, [], env), null);
  assert.equal(pythonExamplePaths(request, [{ ...edits[0], editOutcome: { applied: false } }], env), null);
  assert.deepEqual(pythonExamplePaths(request, [...edits,
    { action: { a: "delete_file", p: "unit.py" }, editApplied: true },
    { action: { a: "move_file", from: "more/ops.py", to: "renamed.py" }, editApplied: true },
  ], env), ["renamed.py"]);
  for (const p of ["../bad.py", "/elsewhere.py", ".hidden/pkg.py", "-x.py", "a/../b.py", "x; y.py", "a\nb.py", "bad.txt"])
    assert.equal(pythonExampleCommand([p]), null, p);
  assert.equal(pythonExampleCommand(Array(65).fill("a.py")), null);
});

test("the native alias accepts no caller paths and becomes one ordinary shell request", () => {
  const allowed = ["shell", tool];
  const args = ["unit.py"];
  assert.equal(qwen4Tools([tool]).length, 0);
  assert.equal(qwen4Tools(allowed).at(-1).function.name, tool);
  const run = (reply, verbs = allowed, paths = args) => qwen4ToolAction(reply, verbs, false, null, paths);
  const raw = run(send(makeCall()));
  const action = parseAction(raw).action;
  assert.equal(action.a, "shell");
  assert.equal(action.c, pythonExampleCommand(args));
  assert.equal(run(send(makeCall({ paths: ["extra.py"] }))), "");
  assert.equal(run(send(makeCall(), makeCall())), "");
  assert.equal(run(send(makeCall()), [tool]), "");
  assert.equal(run(send(makeCall()), ["shell"]), "");
  assert.equal(run(send(makeCall()), allowed, null), "");
});

test("literal examples compare real return values without evaluating docstring code", t => {
  if (spawnSync("python3", ["-V"]).status !== 0) return t.skip("Python unavailable");
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-example-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const run = () => spawnSync("/bin/sh", ["-c", pythonExampleCommand(["a.py", "b.py"])], { cwd, encoding: "utf8" });
  const write = (p, code) => fs.writeFileSync(path.join(cwd, p), code);
  write("a.py", `def scale(value, factor=2):
    """Examples. scale(5) == 10; scale(4, factor=3) == 12.
    >>> scale(6)
    12
    scale(open("sentinel", "w")) == 1
    """
    return value * factor
`);
  write("b.py", `def present(x):
    """Examples. present({}) is False."""
    return bool(x)
`);
  const pass = run();
  assert.equal(pass.status, 0, pass.stderr);
  assert.match(pass.stdout, /Checked 4 literal examples in 2 edited modules. Skipped 1/);
  assert.doesNotMatch(pass.stdout, /parameterized check passed|Suggested summary/);
  assert.ok(!fs.existsSync(path.join(cwd, "sentinel")));
  write("b.py", 'def present(x):\n    """present({}) is False"""\n    return 0\n');
  assert.match(run().stderr, /AssertionError: b.py present/);
  write("b.py", 'def undocumented(): return 0\n');
  assert.match(run().stderr, /no supported examples in b.py/);
  fs.unlinkSync(path.join(cwd, "b.py"));
  fs.symlinkSync("a.py", path.join(cwd, "b.py"));
  assert.match(run().stderr, /unsupported example path/);
});

test("the batch result describes only completed examples and detects early exits", t => {
  if (spawnSync("python3", ["-V"]).status !== 0) return t.skip("Python unavailable");
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-batch-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const run = () => spawnSync("/bin/sh", ["-c", pythonExampleCommand(["a.py", "b.py"])], {cwd, encoding:"utf8"});
  const code = 'def inc(x):\n    """inc(2) == 3"""\n    return x + 1\n';
  fs.writeFileSync(path.join(cwd, "a.py"), "import sys\ndel sys.argv[1:]\n" + code);
  const target = path.join(cwd, "b.py");
  fs.writeFileSync(target, code);
  const pass = run();
  assert.equal(pass.status, 0, pass.stderr);
  assert.match(pass.stdout, /Checked 2 literal examples in 2 edited modules\. Skipped 0/);
  assert.match(pass.stdout, /parameterized check passed for these examples.*other required tests/);
  assert.match(pass.stdout, /Suggested summary.*2 documented examples passed across 2 edited modules/);
  assert.match(pass.stdout, /requested details/);
  for (const broken of [code + "raise SystemExit(0)\n", code.replace("return x + 1", "raise SystemExit(0)")]) {
    fs.writeFileSync(target, broken);
    const fail = run();
    assert.notEqual(fail.status, 0);
    assert.match(fail.stderr, /example run exited early in b\.py/);
    assert.doesNotMatch(fail.stdout, /parameterized check passed|Suggested summary/);
  }
});
