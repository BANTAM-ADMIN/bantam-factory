import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DONE_GATES } from "../src/done-gates.js";
import test from "node:test";
import assert from "node:assert/strict";
import { requiredOutputPaths } from "../src/logic/missing-outputs.js";

test("a named source after the requested file is not a second output", () => {
  for (const task of [
    "Write out.json for original.json. Do not edit original.json.",
    "Create `out.json` from the input file `archive/input.json`.",
    "Save 'out.json' using 'template.yaml' and leave the data intact.",
  ]) assert.deepEqual(requiredOutputPaths(task), ["out.json"]);
});

test("lists, separate requests and standalone paths remain obligations", () => {
  for (const task of [
    "Write out.json and other.json.",
    "Write out.json for sample.csv and then write other.json.",
    "Write out.json from source.csv. Also create other.json.",
    "Save these files:\n- out.json\n- other.json",
    "Write out.json for today, and other.json for tomorrow.",
  ]) assert.deepEqual(requiredOutputPaths(task), ["out.json","other.json"]);
});

test("distinguishes qualified sources and commands from new deliverables", () => {
  for (const task of [
    "Write view.sql for PostgreSQL using input.sql. Run python audit.py and save stdout to out.csv.",
    "Write `view.sql` for the warehouse from `source.sql`. Invoke `node tools/inspect.js`, then export results as out.csv.",
    "Write view.sql from a.csv. Execute python3 -B tools/inspect.py and save the output as out.csv.",
    "Write view.sql for the dashboard and create out.csv using schema.json.",
    "Write view.sql then run python tools.py and save the output as out.csv.",
    "Run ./inspect.sh and write view.sql and out.csv.",
  ]) assert.deepEqual(requiredOutputPaths(task), ["view.sql", "out.csv"], task);
});

test("a description belongs to the requested file, not the files it cites", () => {
  for (const task of [
    "Also write index.md containing the section titles.",
    "Write `index.md` containing links to logo.svg and cover.png.",
    "Create index.md containing rows from ledger.csv.",
    "index.md should be written.",
  ]) assert.deepEqual(requiredOutputPaths(task), ["index.md"], task);
  assert.deepEqual(requiredOutputPaths("Write index.md containing a link to save.svg and create x.csv and y.csv."), ["index.md", "x.csv", "y.csv"]);
  assert.deepEqual(requiredOutputPaths("Write index.md containing a link to logo.svg and then save note.txt."), ["index.md", "note.txt"]);
  for (const task of [
    "I have saved index.md containing a list of headings.",
    "You are given a file containing references to previously generated cards.json.",
    "We created out.csv containing rows from ledger.csv.",
  ]) assert.deepEqual(requiredOutputPaths(task), [], task);
});


test("completion gate protects the source and still requires a fresh final file", t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-output-operands-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const task = "Write spec.txt for mobile using notes.md. Run python tools.py and save stdout to demo.csv. Write info.json containing the row count.";
  for (const file of ["notes.md", "tools.py", "info.json"]) {
    const target = path.join(workspace, file);
    fs.writeFileSync(target, "old");
    fs.utimesSync(target, 10, 10);
  }
  const runStartedAt = Date.now() - 5000;
  const gate = DONE_GATES.find(g => g.name === "missing_outputs");
  const check = () => gate.evaluate({task, workspace, turns: [], runStartedAt, count: () => 0});
  fs.writeFileSync(path.join(workspace, "spec.txt"), "blue");
  assert.match(check(), /demo\.csv \(missing\)/);
  assert.doesNotMatch(check(), /notes\.md|tools\.py/);
  fs.writeFileSync(path.join(workspace, "demo.csv"), "x\n");
  assert.match(check(), /info\.json \(untouched/);
  fs.writeFileSync(path.join(workspace, "info.json"), '{"rows":1}');
  assert.equal(check(), null);
});
