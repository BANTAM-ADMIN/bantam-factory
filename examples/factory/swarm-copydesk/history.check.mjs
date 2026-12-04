import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const { createHistory } = await import(pathToFileURL(resolve("history.mjs")));

const h = createHistory("a");
const second = createHistory("x");
h.push("b"); h.push("c"); h.undo(); assert.equal(h.read(), "b");
h.push("d"); h.redo(); assert.equal(h.read(), "d");
h.undo(); h.undo(); h.undo(); assert.equal(h.read(), "a");
assert.equal(second.read(), "x");
