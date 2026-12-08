import assert from "node:assert/strict";
import { createJournal } from "./journal.mjs";

const journal = createJournal();
const row = { id: "x", outcome: "declined", free: 1 };
assert.equal(journal.find("x"), undefined);
journal.record(row);
journal.record({ ...row, free: 9 });
assert.deepEqual(journal.find("x"), row);
