import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chatChanges } from "../src/chat-changes.js";
import { canonicalWebAnswer } from "../src/web-conversation.js";
import { prepareChatStorage } from "../src/chat-storage.js";

test("the change list uses only recorded edits and retained shell changes", () => {
  const turns = [
    { parsedAction: { a: "read_file", p: "notes.md" } },
    { parsedAction: { a: "write_file", p: "failed.md" }, editApplied: false },
    { parsedAction: { a: "write_batch", files: [{ p: "a.md" }, { p: "b.md" }] }, editApplied: true },
    { parsedAction: { a: "patch", edits: [{ p: "./a.md" }, null, { p: "c.md" }] }, editApplied: true },
    { action: { a: "move_file", from: "c.md", to: "docs/c.md" }, editApplied: true },
    { action: { a: "delete_file", p: "b.md" }, editApplied: true },
    { shellChangedPaths: ["reverted.md"], shellScopeRollback: { violations: ["reverted.md"] } },
    { shellChangedPaths: ["docs/c.md", "report.txt"] },
    { action: { a: "edit_lines", p: "d.py" }, editApplied: true },
  ];
  assert.deepEqual(chatChanges(turns), [
    { path: "a.md", removed: false },
    { path: "b.md", removed: true },
    { path: "c.md", removed: true },
    { path: "docs/c.md", removed: false },
    { path: "report.txt", removed: false },
    { path: "d.py", removed: false },
  ]);
  assert.deepEqual(
    chatChanges([...turns, { editApplied: true, action: { a: "write_file", p: "b.md" } }])[1],
    { path: "b.md", removed: false },
  );
});

test("malformed actions and paths outside the project never become file links", () => {
  assert.deepEqual(chatChanges(null), []);
  assert.deepEqual(
    chatChanges([
      null,
      {},
      { editApplied: true, parsedAction: { a: "patch", edits: {} } },
      { editApplied: true, action: { a: "write_batch", files: "broken" } },
      {
        shellChangedPaths: [
          null,
          2,
          "../key",
          "/etc/passwd",
          "C:/bad",
          "x\\y",
          "a/.env",
          ".git/index",
          "a//b",
          "a/../b",
          "\x1b[2J",
          "a\nb",
          "a\u202eb",
          "x".repeat(1025),
        ],
      },
    ]),
    [],
  );
  assert.equal(
    chatChanges([{ shellChangedPaths: Array.from({ length: 400 }, (_, i) => String(i)) }]).length,
    200,
  );
});

test("the returned web answer includes editable paths without copying private turn data", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bantam-changes-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(prepareChatStorage(root), "runs");
  fs.mkdirSync(dir, { recursive: true });
  const now = Date.now();
  fs.writeFileSync(
    path.join(dir, "2026-01-chat-r0.json"),
    JSON.stringify({
      startedAt: new Date(now).toISOString(),
      partial: false,
      request: "write",
      summary: "Saved.",
      disposition: "done",
      turns: [
        { editApplied: true, parsedAction: { a: "write_file", p: "guide.md", content: "private" } },
        { action: { a: "shell", c: "an internal command" }, shellChangedPaths: ["docs/help.md"] },
      ],
    }),
  );
  assert.deepEqual(await canonicalWebAnswer(root, "write", now), {
    text: "Saved.",
    status: "done",
    files: [
      { path: "guide.md", removed: false },
      { path: "docs/help.md", removed: false },
    ],
  });
});
