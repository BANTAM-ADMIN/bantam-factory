import assert from "node:assert/strict";
import { createOffice } from "./office.mjs";

const submit = createOffice(2);
const request = Object.freeze({ id: "1", kind: "book", booking: "X", seats: 3 });
const first = submit(request);
assert.deepEqual(first, { id: "1", outcome: "declined", free: 2 });
first.free = -1;

assert.deepEqual(submit({ id: "2", kind: "book", booking: "X", seats: 1 }),
  { id: "2", outcome: "accepted", free: 1 });
assert.deepEqual(submit({ ...request, kind: "cancel" }),
  { id: "1", outcome: "declined", free: 2 });
assert.deepEqual(submit({ id: "3", kind: "cancel", booking: "X" }),
  { id: "3", outcome: "accepted", free: 2 });
