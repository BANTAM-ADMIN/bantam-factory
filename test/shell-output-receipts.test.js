import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { emptyDoneObjection } from "../src/done-guard.js";
import { hasCurrentShellOutput, missingOutputsObjection, requiredOutputPaths } from "../src/logic/missing-outputs.js";
import { WorkspaceCoherenceTracker } from "../src/workspace-coherence.js";
import { DONE_GATES } from "../src/done-gates.js";

const task = "From original.txt create summary-data.txt in the project root containing exactly two lines.";
const name = "summary-data.txt";
function example(t, data = "north\nsouth\n") {
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "out-rec-")));
  t.after(() => fs.rmSync(workspace, { force: true, recursive: true }));
  fs.writeFileSync(path.join(workspace, "original.txt"), "unchanged");
  const full = path.join(workspace, name);
  fs.writeFileSync(full, data);
  const tracker = new WorkspaceCoherenceTracker(workspace);
  tracker.watch(["original.txt", name]);
  const turn = {
    action: { a: "shell", c: "python write.py" },
    shellChangedPaths: [name],
    shellExecution: { exitCode: 0, invalidated: true },
    workspaceCoherence: { fingerprints: tracker.snapshot(), pendingPaths: [] },
  };
  return { full, workspace, turn };
}
test("the empty-work guard recognizes a nonstandard filename with a current, successful shell write", t => {
  const { workspace, turn } = example(t);
  const options = { task, workspace };
  assert.ok(hasCurrentShellOutput([turn], task, workspace));
  assert.equal(emptyDoneObjection([turn], 0, options), null);
  assert.equal(DONE_GATES.find(g => g.name === "empty_done").evaluate({
    ...options, turns: [turn], count: () => 0,
  }), null);
  assert.equal(missingOutputsObjection([turn], 0, options), null);
  assert.equal(turn.shellExecution.invalidated, true);
  for (const changed of [["original.txt"], ["review/"+name], [], undefined]) {
    const forged = { ...turn, shellChangedPaths: changed };
    assert.ok(emptyDoneObjection([forged], 0, options));
  }
});
test("authorship never waives an explicit output shape requirement", t => {
  const { workspace, turn } = example(t, "north,south");
  assert.equal(emptyDoneObjection([turn], 0, {task, workspace}), null);
  assert.ok(missingOutputsObjection([turn], 0, {task, workspace}));
});
test("only the most recent successful write can count, and only with the current bytes", t => {
  const { workspace, turn, full } = example(t);
  const previous = () => hasCurrentShellOutput([turn], task, workspace);
  assert.equal(previous(), true);
  for (const issue of [undefined, {exitCode: 1}, {exitCode: 0, error: "partial"},
    ...["timedOut","interrupted","bufferExceeded","blocked","workspaceReadOnly"].map(k => ({exitCode: 0,[k]: true}))]) {
    const bad = {...turn, shellExecution: issue};
    assert.equal(hasCurrentShellOutput([turn, bad], task, workspace), false);
  }
  for (const flags of [{controllerStop:true}, {shellScopeRollback:{restored:[name]}},
    {shellScopeRollback:{violations:["other"]}}, {workspaceCoherence:{}},
    {workspaceCoherence: {...turn.workspaceCoherence, pendingPaths:[name]}}]) {
    assert.equal(hasCurrentShellOutput([turn, {...turn,...flags}], task, workspace), false);
  }
  fs.writeFileSync(full, "south\nnorth\n");
  assert.equal(previous(), false);
  fs.unlinkSync(full);
  assert.equal(previous(), false);
  const parked = path.join(workspace,"copy");
  fs.writeFileSync(parked, "north\nsouth\n");
  fs.symlinkSync(parked, full);
  assert.equal(previous(), false);
});
test("an empty write and a script mentioned as an input cannot establish delivery", t => {
  const { workspace, turn } = example(t, "");
  assert.equal(hasCurrentShellOutput([turn], task, workspace), false);
  const read = "Create a dashboard from summary-data.txt";
  assert.equal(hasCurrentShellOutput([turn], read, workspace), false);
});

test("source first phrasing excludes the input without losing a later output", () => {
  for (const prefix of ["From", "Using the input file", "Read", "Please load"]) {
    assert.deepEqual(requiredOutputPaths(prefix + " ledger.txt, create bill.csv."), ["bill.csv"]);
  }
  assert.deepEqual(requiredOutputPaths("balance.csv should be written."), ["balance.csv"]);
});
