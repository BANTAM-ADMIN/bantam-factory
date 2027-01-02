// Context audits offer bounded checks from specific observed outcomes.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ContextAuditSentinel } from "../src/logic/context-audit.js";

const FAIL = 'ERROR: "old" text not found in src/render.js.';
const OK = "replaced 1 occurrence in src/render.js";
const R = { a: "replace", p: "src/render.js" };

test("two consecutive failed edits to one file draw the re-grounding audit, once", () => {
  const s = new ContextAuditSentinel();
  assert.equal(s.note({ action: R, observation: FAIL, now: 1000 }), null);
  const note = s.note({ action: R, observation: FAIL, now: 2000 });
  assert.match(note, /\[context-audit\] 2 consecutive edits to src\/render\.js/);
  assert.match(note, /read_file the exact/);
  assert.equal(s.note({ action: R, observation: FAIL, now: 3000 }), null, "capped per episode");
});

test("repeated NO_CHANGE edits request a byte check without claiming a cause", () => {
  const s = new ContextAuditSentinel();
  const NOOP = "NO_CHANGE: maze.py already has the requested content; this action did not edit the workspace.";
  assert.equal(s.note({ action: { a: "write_file", p: "maze.py" }, observation: NOOP, now: 1000 }), null);
  const note = s.note({ action: { a: "replace", p: "maze.py" }, observation: NOOP, now: 2000 });
  assert.match(note, /\[context-audit\]/);
  assert.match(note, /did not apply|already present/);
  assert.doesNotMatch(note, /Your picture.*has diverged|file does not say what you remember/);
});

test("a successful edit resets the episode; divergence can be caught again", () => {
  const s = new ContextAuditSentinel();
  s.note({ action: R, observation: FAIL, now: 1000 });
  s.note({ action: R, observation: OK, now: 2000 });
  assert.equal(s.note({ action: R, observation: FAIL, now: 3000 }), null, "streak restarted at 1");
  assert.ok(s.note({ action: R, observation: FAIL, now: 4000 }), "fires again at 2");
});

test("an outlier turn wall draws the audit only after a baseline, capped at two", () => {
  const s = new ContextAuditSentinel({ wallFloorMs: 20000 });
  let t = 0;
  const tick = (ms, obs = "listing") => s.note({ action: { a: "inspect" }, observation: obs, now: (t += ms) });
  for (let i = 0; i < 6; i++) assert.equal(tick(3000), null, "steady turns are quiet");
  const note = tick(45000);
  assert.match(note, /\[context-audit\] That turn took 45s against a 3s median/);
  assert.match(note, /long turn alone does not establish a context problem/);
  assert.ok(tick(50000), "second audit allowed");
  assert.equal(tick(60000), null, "third is capped");
});

test("steady fast turns under the floor never fire even at 3x median", () => {
  const s = new ContextAuditSentinel();
  let t = 0;
  const tick = (ms) => s.note({ action: { a: "inspect" }, observation: "x", now: (t += ms) });
  for (let i = 0; i < 6; i++) tick(2000);
  assert.equal(tick(9000), null, "9s is 4.5x median but under the 20s floor");
});

test("wired: a run that thrashes on replace gets the audit in its observation", async (t) => {
  const { runAgent } = await import("../src/agent.js");
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-context-audit-"));
  t.after(() => fs.rmSync(ws, { recursive: true, force: true }));
  fs.writeFileSync(path.join(ws, "package.json"), '{"type":"module","scripts":{"test":"node --test"}}');
  fs.writeFileSync(path.join(ws, "target.js"), 'export const value = "initial";\n');
  fs.writeFileSync(path.join(ws, "target.test.js"), [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'import { value } from "./target.js";',
    'test("value fixed", () => assert.equal(value, "fixed"));',
  ].join("\n"));
  const outputs = [
    JSON.stringify({ a: "replace", p: "target.js", old: "not in the file", new: "x" }),
    JSON.stringify({ a: "replace", p: "target.js", old: "also not in the file", new: "x" }),
    JSON.stringify({ a: "write_file", p: "target.js", content: 'export const value = "fixed";\n' }),
    JSON.stringify({ a: "shell", c: "npm test" }),
    JSON.stringify({ a: "done", summary: "Re-grounded on the real bytes and fixed target.js; suite green." }),
  ];
  const model = {
    assistantPrefill: "", actTemperature: null, prompts: [],
    requestCursor() { return this.prompts.length; },
    async complete(prompt) {
      this.prompts.push(String(prompt));
      return { content: outputs.shift(), tokens: 1, stoppedEos: true, stoppedLimit: false, timings: {} };
    },
  };
  const result = await runAgent({
    task: "Fix target.js so the suite passes.", workspace: ws, model, maxTurns: 8,
    interactive: false, useGrammar: false, grounding: false, shellSandbox: "host",
    verificationScript: "npm test",
  });
  assert.equal(result.reachedDone, true);
  assert.doesNotMatch(String(result.turns[0].observation), /\[context-audit\]/);
  assert.match(String(result.turns[1].observation), /\[context-audit\] 2 consecutive edits to target\.js/);
  assert.equal(result.metrics.contextAudits, 1);
});

test("slow applied edits retain the clock and the next warning for a genuine problem", () => {
  const s = new ContextAuditSentinel({ maxWallAudits: 1 });
  let now = 0;
  const tick = (ms, event = {}) => s.note({ ...event, now: (now += ms) });
  for (let i = 0; i < 6; i++) assert.equal(tick(3000), null);
  const action = { a: "patch", edits: [{ p: "a.txt" }, { p: "b.txt" }] };
  assert.equal(tick(45000, { action, editOutcome: { applied: true, paths: ["a.txt", "b.txt"] } }), null);
  assert.equal(tick(3000), null, "the patch interval ended with its own turn");
  assert.equal(tick(50000, { action: R, observation: OK }), null, "archived successful edit");
  assert.match(tick(40000, { action: R, observation: FAIL }), /That turn took 40s/);
  assert.match(tick(3000, { action: R, observation: FAIL }), /2 consecutive edits/);
});

test("a typed failure takes priority over apparently successful prose", () => {
  const s = new ContextAuditSentinel();
  for (let i = 1; i <= 6; i++) s.note({ now: i * 3000 });
  const action = { a: "write_file", p: "report.md" };
  const note = s.note({ action, editOutcome: { applied: false, reason: "other" }, observation: "wrote report.md", now: 58000 });
  assert.match(note, /That turn took 40s/);
});
