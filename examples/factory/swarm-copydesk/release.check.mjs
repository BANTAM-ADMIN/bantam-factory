import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import test from "node:test";
const { editSession } = await import(pathToFileURL(resolve("desk.mjs")));

test("replace only the first literal match", () => {
  const commands = [{"type": "edit", "find": "cat", "text": "fox"}];
  const before = structuredClone(commands);
  assert.deepEqual(editSession("cat cat", commands), ["cat cat", "fox cat"]);
  assert.deepEqual(commands, before);
});

test("undo followed by redo", () => {
  const commands = [{"type": "edit", "find": "old", "text": "new"}, {"type": "undo"}, {"type": "redo"}];
  const before = structuredClone(commands);
  assert.deepEqual(editSession("old", commands), ["old", "new", "old", "new"]);
  assert.deepEqual(commands, before);
});

test("edit on an older revision clears redo", () => {
  const commands = [{"type": "edit", "find": "red", "text": "blue"}, {"type": "undo"}, {"type": "edit", "find": "red", "text": "gold"}, {"type": "redo"}];
  const before = structuredClone(commands);
  assert.deepEqual(editSession("red", commands), ["red", "blue", "red", "gold", "gold"]);
  assert.deepEqual(commands, before);
});

test("a missed edit preserves redo", () => {
  const commands = [{"type": "edit", "find": "oak", "text": "ash"}, {"type": "undo"}, {"type": "edit", "find": "elm", "text": "fir"}, {"type": "redo"}];
  const before = structuredClone(commands);
  assert.deepEqual(editSession("oak", commands), ["oak", "ash", "oak", "oak", "ash"]);
  assert.deepEqual(commands, before);
});

test("an identical replacement preserves redo", () => {
  const commands = [{"type": "edit", "find": "a", "text": "b"}, {"type": "undo"}, {"type": "edit", "find": "a", "text": "a"}, {"type": "redo"}];
  const before = structuredClone(commands);
  assert.deepEqual(editSession("a", commands), ["a", "b", "a", "a", "b"]);
  assert.deepEqual(commands, before);
});

test("edits after an astral character use the same offsets", () => {
  const commands = [{"type": "edit", "find": "cat", "text": "dog"}];
  const before = structuredClone(commands);
  assert.deepEqual(editSession("🦊cat", commands), ["🦊cat", "🦊dog"]);
  assert.deepEqual(commands, before);
});

test("matching an astral character replaces exactly that character", () => {
  const commands = [{"type": "edit", "find": "🦊", "text": "Q"}];
  const before = structuredClone(commands);
  assert.deepEqual(editSession("a🦊z", commands), ["a🦊z", "aQz"]);
  assert.deepEqual(commands, before);
});

test("two astral characters before a match", () => {
  const commands = [{"type": "edit", "find": "ink", "text": "oak"}];
  const before = structuredClone(commands);
  assert.deepEqual(editSession("📚🦊ink.", commands), ["📚🦊ink.", "📚🦊oak."]);
  assert.deepEqual(commands, before);
});

test("a combining mark is a separate code point", () => {
  const commands = [{"type": "edit", "find": "́", "text": ""}];
  const before = structuredClone(commands);
  assert.deepEqual(editSession("áb", commands), ["áb", "ab"]);
  assert.deepEqual(commands, before);
});

test("edit and undo across an emoji", () => {
  const commands = [{"type": "edit", "find": "y", "text": ""}, {"type": "undo"}, {"type": "redo"}];
  const before = structuredClone(commands);
  assert.deepEqual(editSession("x🦊y", commands), ["x🦊y", "x🦊", "x🦊y", "x🦊"]);
  assert.deepEqual(commands, before);
});

test("preserve canonical spelling", () => {
  const commands = [{"type": "edit", "find": "é", "text": "!"}];
  const before = structuredClone(commands);
  assert.deepEqual(editSession("café café", commands), ["café café", "café caf!"]);
  assert.deepEqual(commands, before);
});

test("empty lookup leaves history unchanged", () => {
  const commands = [{"type": "edit", "find": "", "text": "bad"}, {"type": "redo"}];
  const before = structuredClone(commands);
  assert.deepEqual(editSession("z", commands), ["z", "z", "z"]);
  assert.deepEqual(commands, before);
});
