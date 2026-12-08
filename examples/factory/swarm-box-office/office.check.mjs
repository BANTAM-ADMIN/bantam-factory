import assert from "node:assert/strict";
import { createOffice } from "./office.mjs";

const submit = createOffice(2);
assert.deepEqual(submit({ id: "1", kind: "book", booking: "A", seats: 2 }),
  { id: "1", outcome: "accepted", free: 0 });
assert.deepEqual(submit({ id: "2", kind: "cancel", booking: "A" }),
  { id: "2", outcome: "accepted", free: 2 });
