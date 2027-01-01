// Multi-line paste buffering: rapid successive lines within the paste window
// are combined into a single request, not queued as separate ones.
import test from "node:test";
import assert from "node:assert/strict";

import { createPasteBuffer } from "../src/repl-input.js";

function recordingBuffer() {
  const processed = [];
  const { push: handleLine, clear } = createPasteBuffer(line => processed.push(line));
  return { handleLine, clear, processed };
}

test("single line is processed after window", async () => {
  const pb = recordingBuffer();
  pb.handleLine("hello world");
  await new Promise(r => setTimeout(r, 200));
  assert.equal(pb.processed.length, 1);
  assert.equal(pb.processed[0], "hello world");
});

test("rapid multi-line paste is combined into one request", async () => {
  const pb = recordingBuffer();
  pb.handleLine("line one");
  pb.handleLine("line two");
  pb.handleLine("line three");
  await new Promise(r => setTimeout(r, 200));
  assert.equal(pb.processed.length, 1);
  assert.equal(pb.processed[0], "line one\nline two\nline three");
});

test("slow typing produces separate requests", async () => {
  const pb = recordingBuffer();
  pb.handleLine("first");
  await new Promise(r => setTimeout(r, 200));
  assert.equal(pb.processed.length, 1);
  assert.equal(pb.processed[0], "first");

  pb.handleLine("second");
  await new Promise(r => setTimeout(r, 200));
  assert.equal(pb.processed.length, 2);
  assert.equal(pb.processed[1], "second");
});

test("empty line flushes the buffer", async () => {
  const pb = recordingBuffer();
  pb.handleLine("some text");
  pb.handleLine("");  // empty line triggers flush
  await new Promise(r => setTimeout(r, 200));
  assert.equal(pb.processed.length, 1);
  assert.equal(pb.processed[0], "some text");
});

test("a paste preserves indentation and blank lines inside the request", async () => {
  const pb = recordingBuffer();
  for (const line of ["  explain this", "", "def f():", "    return 7", ""]) pb.handleLine(line);
  await new Promise(r => setTimeout(r, 200));
  assert.deepEqual(pb.processed, ["explain this\n\ndef f():\n    return 7"]);
});

test("an approval or interrupt discards previously queued paste input", async () => {
  const pb = recordingBuffer();
  pb.handleLine("yes");
  pb.clear();
  await new Promise(r => setTimeout(r, 200));
  assert.deepEqual(pb.processed, []);
});
