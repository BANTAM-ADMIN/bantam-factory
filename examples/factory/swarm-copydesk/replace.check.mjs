import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const { replaceRange } = await import(pathToFileURL(resolve("replace.mjs")));

assert.equal(replaceRange("🦊abc", {start: 1, end: 3}, "!"), "🦊!c");
assert.equal(replaceRange("ab", {start: 2, end: 2}, "!"), "ab!");
assert.equal(replaceRange("ab", {start: 0, end: 2}, ""), "");
for (const range of [{start: -1,end: 0}, {start: 1,end: 0}, {start: 0,end: 4}, {start: 0.5,end: 1}]) {
  assert.equal(replaceRange("abc", range, "x"), null);
}
