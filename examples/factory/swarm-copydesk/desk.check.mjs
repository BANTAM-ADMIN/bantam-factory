import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const { editSession } = await import(pathToFileURL(resolve("desk.mjs")));

const change = {type: "edit", find: "ink", text: "tea"};
assert.deepEqual(editSession("ink ink", [change, {type:"undo"}, {type:"redo"}]), ["ink ink","tea ink","ink ink","tea ink"]);
assert.deepEqual(editSession("z", [{type:"edit", find:"z", text:""}]), ["z",""]);
