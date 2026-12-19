import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const { editSession } = await import(pathToFileURL(resolve("desk.mjs")));
const { locate } = await import(pathToFileURL(resolve("locate.mjs")));
const { replaceRange } = await import(pathToFileURL(resolve("replace.mjs")));

// A literal replacement models the whole edit without sharing the modules'
// offset convention. Returning text from a callback keeps "$$" literal.
function reference(initial, commands) {
  const history = [initial], snapshots = [initial];
  let cursor = 0;
  for (const command of commands) {
    if (command.type === "edit") {
      const current = history[cursor];
      const next = current.replace(command.find, () => command.text);
      if (next !== current) {
        history.length = cursor + 1;
        history.push(next);
        cursor++;
      }
    } else if (command.type === "undo" && cursor > 0) {
      cursor--;
    } else if (command.type === "redo" && cursor + 1 < history.length) {
      cursor++;
    }
    snapshots.push(history[cursor]);
  }
  return snapshots;
}

test("all 2,401 four-command histories with Unicode, literal edits, branching and no-ops", () => {
  const operations = [
    { type: "undo" }, { type: "redo" },
    { type: "edit", find: "🦊", text: "a" },
    { type: "edit", find: "a", text: "" },
    { type: "edit", find: "z", text: "z" },
    { type: "edit", find: "a🦊", text: "$$" },
    { type: "edit", find: "é", text: "e" },
  ].map(Object.freeze);
  const body = "a🦊za🦊e\u0301";
  for (const a of operations) for (const b of operations) {
    for (const c of operations) for (const d of operations) {
      const commands = Object.freeze([a, b, c, d]);
      assert.deepEqual(editSession(body, commands), reference(body, commands), JSON.stringify(commands));
    }
  }
});

test("literal locations and invalid ranges use code points throughout", () => {
  assert.deepEqual(locate("🐈e\u0301🐕", "🐕"), { start: 3, end: 4 });
  assert.equal(locate("e\u0301", "é"), null);
  for (const [start, end] of [[-1, 0], [0.1, 1], [2, 1], [0, 3], [0, "1"]]) {
    assert.equal(replaceRange("🐈a", { start, end }, "b"), null);
  }
  assert.equal(replaceRange("🐈a", { start: 1, end: 1 }, "🐕"), "🐈🐕a");
});
