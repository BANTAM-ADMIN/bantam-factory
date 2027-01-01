import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { missingOutputsObjection, requiredOutputPaths } from "../src/logic/missing-outputs.js";

function setup(t) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-saved-lines-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const file = path.join(workspace, "status.txt");
  return { file, workspace, check: (task, tries = 0) => missingOutputsObjection([], tries, { task, workspace }) };
}

test("a root qualifier preserves the requested file and leaves input references alone", (t) => {
  const { file, check } = setup(t);
  const task = "Create `status.txt` in the workspace root containing exactly two lines. Use jobs.csv.";
  assert.deepEqual(requiredOutputPaths(task), ["status.txt"]);
  assert.match(check(task), /missing/);
  fs.writeFileSync(file, "waiting, ready\n");
  assert.match(check(task), /status\.txt contains 1 line.*exactly 2/);
  assert.equal(check(task, 2), null);
  for (const content of ["waiting\nready", "waiting\nready\n", "waiting\r\nready\r\n"]) {
    fs.writeFileSync(file, content);
    assert.equal(check(task), null);
  }
  fs.writeFileSync(file, "waiting\nready\n\n");
  assert.match(check(task), /contains 3 lines/);
});

test("validate the saved file, including shell writes, with no claim about its values", (t) => {
  const { file, check } = setup(t);
  fs.writeFileSync(file, "a\nb");
  assert.match(check("Write status.txt with exactly 4 lines."), /contains 2 lines/);
  for (const task of [
    "Use status.txt containing exactly 4 lines to compute the total.",
    "Build a CLI that should write status.txt with exactly four lines.",
    "Create status.txt containing no more than four lines.",
    "Write status.txt with exactly two lines per item.",
    "Write status.txt with exactly 6 lines beginning with WARN.",
    "Write status.txt with exactly 5 lines. Write status.txt with exactly 2 lines.",
    "Write status.txt from input.csv containing exactly 4 lines.",
  ]) assert.equal(check(task), null, task);
});

test("skip binary, large and linked files for line inspection", (t) => {
  const { file, workspace, check } = setup(t);
  const task = "Save status.txt containing exactly 4 lines.";
  for (const content of [Buffer.from("a\0b"), "x".repeat(129 * 1024)]) {
    fs.writeFileSync(file, content);
    assert.equal(check(task), null);
  }
  fs.renameSync(file, path.join(workspace, "other"));
  fs.writeFileSync(path.join(workspace, "other"), "one");
  fs.symlinkSync("other", file);
  assert.equal(check(task), null);
});
