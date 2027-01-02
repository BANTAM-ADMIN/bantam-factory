import test from "node:test";
import assert from "node:assert/strict";
import { refactorSurfaceObjection } from "../src/done-guard.js";
import { functionTarget } from "../src/logic/python-function-surface.js";

const request = "Refactor lines.py and update the rules. Keep the function signature. band(readings) returns a label.";
const options = { task: request, verifierConfigured: false, workspaceGeneration: 4 };
const edit = { action: { a: "replace", p: "lines.py" }, editApplied: true };
const load = "from lines import band";
const one = "assert band([]) == 'absent'";
const two = "assert band([(-8, 1), (9, 4)]) == 'warm', 'sample'";
const body = `${load}\n${one}\n${two}`;
const direct = (script) => `python3 -c "${script}"`;
function run(c, extra = {}) {
  const action = { a: "shell", c };
  const shellExecution = { command: c, executedCommand: c, exitCode: 0, generation: 4, invalidated: false, ...extra };
  return { parsedAction: action, shellExecution, observation: "All tests passed." };
}
const gate = (turns, opts = {}) => refactorSurfaceObjection(turns, 0, { ...options, ...opts });

test("two direct assertion cases in a successful function probe suffice", () => {
  for (const cmd of [
    direct(body),
    direct(`\n${load}\n# ordinary input\n${one}\n\n${two}\nprint(1)\n`),
    direct(`${load}\nassert band(-1) == 1\nassert band([2.50]) == 3.0`),
    "python -c 'from lines import band\nassert band(1) is None\nassert band(2) is True'",
    "cd /workspace && " + direct(body),
  ])
    assert.equal(gate([edit, run(cmd)]), null, cmd);
  assert.equal(gate([edit, run(direct(load + "\n" + one)), run(direct(load + "\n" + two))]), null);
});

test("do not treat shell text, an unavailable receipt or stale work as proof", () => {
  const cmd = direct(body);
  const check = (turns) => assert.match(gate(turns), /assert expected returns/);
  for (const changed of [
    { exitCode: 2 },
    { generation: 3 },
    { generation: undefined },
    { blocked: true },
    { timedOut: true },
    { interrupted: true },
    { invalidated: true },
    { signal: 9 },
    { error: "failed" },
    { bufferExceeded: true },
    { command: "echo" },
    { executedCommand: cmd + " || true" },
  ])
    check([edit, run(cmd, changed)]);
  for (const evidence of [
    { status: "fail" },
    { status: "pass", generation: 2 },
    { status: "unverified" },
    { status: "pass", generation: 4, uncertainty: "filtered" },
  ])
    check([edit, { ...run(cmd), verificationEvidence: evidence }]);
  check([edit, { ...run(cmd), shellExecution: null }]);
  check([run(cmd), edit]);
  check([edit, run(cmd), edit]);
  check([edit, run(cmd), { parsedAction: { a: "shell", c: "echo hello" } }, edit]);
  assert.equal(gate([edit], { verifierConfigured: true }), null);
  assert.equal(refactorSurfaceObjection([edit], 1, options), null);
});

test("reject ambiguous, masked or unrelated library evidence", () => {
  const cmd = direct(body);
  for (const s of [
    cmd + " || true",
    cmd + "; echo ok",
    cmd + " | head",
    cmd + " 2>&1",
    "PYTHONOPTIMIZE=1 " + cmd,
    cmd.replace(" -c", " -O -c"),
    cmd.replace("python3", "printf"),
    cmd.replace("import band", "import other"),
    cmd.replace("from lines", "from other"),
    cmd.replace("assert", "print"),
    cmd.replace(two, "# " + two),
    cmd.replace(two, one),
    cmd.replace(two, "assert band([ ]) == 'absent'"),
    cmd.replace(two, "assert band(1) == band(1)"),
    cmd.replace(two, "assert band(1) == 42 or True"),
    cmd.replace(two, "assert band(2) == arbitrary"),
    cmd.replace(two, "assert band(1) == 2 - 1"),
    cmd.replace(two, "assert band(x) == 5"),
    cmd.replace(one, "if False:\n    " + one),
    cmd.replace(one, "band = fake\n" + one),
    cmd.replace(one, "raise SystemExit(0)\n" + one),
    cmd.replace(one, "'''\n" + one).replace(two, two + "\n'''"),
    cmd.replace(two, "assert band($(date)) == 5"),
    cmd.replace(two, "assert band(3) == 1; exit()"),
    cmd.replace(two, "assert band(3) == 'ok' \\\n or True"),
  ]) {
    assert.match(gate([edit, run(s)]), /assert expected returns/, s);
  }
});

test("CLI, mixed scope and missing identifiers retain the process checks", () => {
  const cli = (turns) => assert.match(gate(turns), /exit codes/);
  for (const suffix of [
    " Also keep stdout.",
    " Run the CLI.",
    " Check --help.",
    " A separate command.",
    " Preserve exit status.",
    " Also edit points.py.",
    " The other helper is band2(x).",
    " Preserve command-line behavior.",
    " Keep __main__.",
    " Now run python lines.py.",
    " Test python -m lines.",
    " Also test other.foo(1).",
    " Inspect utils/alt.py.",
  ]) {
    assert.equal(functionTarget(request + suffix, [edit]), null);
    assert.match(gate([edit, run(direct(body))], { task: request + suffix }), /exit codes/);
  }
  for (const signature of ["", "band", "band(obj.x)"]) {
    assert.equal(functionTarget(request.replace("band(readings)", signature), [edit]), null);
  }
  cli([{ ...edit, action: { a: "replace", p: "elsewhere.py" } }, run(direct(body))]);
  cli([edit, { ...edit, action: { a: "replace", p: "other.js" } }, run(direct(body))]);
  cli([edit, run("python3 lines.py --help"), run(direct(body))]);
  cli([edit, run("python -m lines"), run(direct(body))]);
  cli([edit, { ...run("sed -i s/x/y/ lines.py"), sourceEditedByShell: true }, run(direct(body))]);
  assert.equal(gate([{ ...edit, editApplied: false }]), null);
});

test("a named API migration can delete a dependency and write release notes", () => {
  const task = "Reimplement prices.quote() in prices.py without changing behavior, delete prior.py and write notes.md.";
  const changed = (p, a = "write_file") => ({ parsedAction: { a, p }, editApplied: true });
  const turns = [changed("notes.md"), changed("prices.py"), changed("prior.py", "delete_file")];
  const req = { ...options, task };
  const body =
    "import prices\n# Sample the public interface\nassert prices.quote('A', 0) == '0'\nassert prices.quote('B', 9) == '9'\nprint('OK')";
  assert.equal(gate([...turns, run(direct(body))], req), null);
  assert.equal(
    gate(
      [
        ...turns,
        run(direct(body.replace("import prices", "from prices import quote").replaceAll("prices.quote", "quote"))),
      ],
      req,
    ),
    null,
  );
  for (const text of [
    body.replace("import prices", "import other"),
    body.replace("import prices", "from prices import quote"),
    body.replace("prices.quote", "other.quote"),
    body.replace("prices.quote", "prices.tax"),
    body.replace("assert prices.quote", "assert quote"),
    body.replace("assert prices.quote", "if True: assert prices.quote"),
  ])
    assert.match(gate([...turns, run(direct(text))], req), /expected returns/);
  for (const extra of [
    changed("report.js"),
    changed("other.py"),
    changed("another.md"),
    changed("prices.py", "delete_file"),
    changed("prior.py"),
  ])
    assert.match(gate([...turns, extra, run(direct(body))], req), /exit codes/);
  for (const text of [
    task + " Also run a CLI.",
    task + " And migrate costs.tax().",
    task + " Keep old(x).",
    task + " Inspect other.py.",
    task + " Also handle clients.charge().",
  ])
    assert.equal(functionTarget(text, turns), null);
  assert.equal(functionTarget(task, turns.slice(0, 2)), null);
});
test("alternate quotes around a literal do not create a distinct probe", () => {
  const a = direct(load + "\nassert band('x') == 0");
  const b = "python -c '" + load + '\nassert band("x") == 0' + "'";
  assert.match(gate([edit, run(a), run(b)]), /expected returns/);
});

test("the done dispatcher checks the actual command on the current revision", async () => {
  const { evaluateDoneGates } = await import("../src/done-gates.js");
  const { shellExecutionReceipt } = await import("../src/verification-evidence.js");
  const cmd = direct(body);
  const receipt = shellExecutionReceipt({ command: cmd, executedCommand: cmd, exitCode: 0 }, { generation: 4 });
  const check = (changes = {}) =>
    evaluateDoneGates({
      ...options,
      workspace: process.cwd(),
      interactive: false,
      turns: [edit, { ...run(cmd), shellExecution: { ...receipt, ...changes } }],
      count: (name) => (name === "refactor_surface" ? 0 : 1000),
    });
  assert.equal(check(), null);
  for (const change of [
    { generation: 3 },
    { aborted: true },
    { invalidated: true },
    { exitCode: 1 },
    { executedCommand: "echo ok" },
  ]) {
    assert.equal(check(change)?.gate, "refactor_surface");
  }
});
