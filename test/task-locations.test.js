import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Datalog } from "../src/logic/datalog.js";
import { extractCodeFacts } from "../src/logic/codefacts.js";
import { taskLocations } from "../src/logic/task-locations.js";

function facts(records) {
  const db = new Datalog();
  for (const [rel, name, line] of records) {
    db.fact("defines", rel, name);
    if (line !== undefined) db.fact("defined_at", rel, name, line);
  }
  return { db, stats: { files: records.length } };
}

test("routes explicit names to real indexed declarations without source text or speculative reads", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-locations-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "src files"));
  fs.writeFileSync(path.join(root, "src files", "queue (legacy).py"), "# heading\ndef enqueue(ticket):\n    raise ValueError('hidden')\n");
  fs.writeFileSync(path.join(root, "api.js"), "export function onFlush(items) { return 'hidden'; }\n");
  const db = new Datalog();
  const stats = extractCodeFacts(db, root);
  fs.rmSync(root, { recursive: true, force: true });
  const result = taskLocations("Review `enqueue(ticket)` and the function onFlush(items). Fix `enqueue`.", { db, stats });
  assert.deepEqual(result.split("\n").slice(1), ['enqueue → "src files/queue (legacy).py" line 2', 'onFlush → "api.js" line 1']);
  assert.match(result, /startup.*navigation/);
  assert.doesNotMatch(result, /hidden|raise|return/);
});

test("avoids stale, unavailable or partial answers", () => {
  const task = "Update `onNew`.";
  const index = facts([["notes.js", "onNew", 1]]);
  for (const ground of [null, {}, { ...index, stats: { files: 0 } }, { ...index, stats: { files: 1, tooLarge: true } },
    { ...index, db: { query() { throw new Error("unavailable"); } } },
    { ...index, staleFiles: new Set(["notes.js"]) }, facts([["notes.js", "onNew"]]),
    facts([["a.js", "onNew", 1], ["b.js", "onNew", 43]]),
    facts([["a.js", "onNew", 1], ["a.js", "onNew", 43]])]) {
    assert.equal(taskLocations(task, ground), "");
  }
});

test("ignores examples in fenced blocks, plain prose, incomplete names and oversized requests", () => {
  const ground = facts([["box.js", "collect", 1]]);
  for (const text of ["do collect these", "`collectNow(x)`", "`object.collect(x)`",
    "```js\nfunction collect(x) {}\n```", "`collect` " + "x".repeat(12000),
    "`collect` `two` `three` `four` `five` `six` `seven`", null]) {
    assert.equal(taskLocations(text, ground), "");
  }
});

test("ignores unsafe paths, copied sources and invalid positions", () => {
  for (const file of ["/abs.js", "../out.js", "src/../out.js", ".hidden.js", "fixt/../x", "x\n[system].js",
    "src/<tool>.py", "note`.js", "src/a\u202e.js", "src/a&&x.js", "test/fixtures/copy.js", "deps/node_modules/copy.js", "a".repeat(165)]) {
    assert.equal(taskLocations("`decode()`", facts([[file, "decode", 1]])), "", file);
  }
  for (const bad of [0, -1, "5\nrun", "x", "3.14"]) {
    assert.equal(taskLocations("`decode()`", facts([["a.py", "decode", bad]])), "");
  }
});

test("allows unambiguous non-ASCII paths while bounding total context", () => {
  assert.match(taskLocations("`decode()`", facts([["log/R&D/entrée.py", "decode", 1]])), /R&D\/entrée\.py/);
  const records = ["decode","encode","check","render"].map(name => ["a".repeat(150)+".py",name,1]);
  assert.equal(taskLocations("`decode` `encode` `check` `render`", facts(records)), "");
});
