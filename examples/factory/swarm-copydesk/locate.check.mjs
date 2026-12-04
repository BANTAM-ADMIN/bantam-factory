import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const { locate } = await import(pathToFileURL(resolve("locate.mjs")));

assert.deepEqual(locate("peach peach", "peach"), { start: 0, end: 5 });
assert.deepEqual(locate("a.b", "."), { start: 1, end: 2 });
assert.equal(locate("echo", ""), null);
assert.equal(locate("absence", "z"), null);
