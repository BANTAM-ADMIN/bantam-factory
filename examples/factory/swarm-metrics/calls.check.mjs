import assert from "node:assert/strict";
import { measure } from "./calls.mjs";

assert.equal(measure({ requests: [] }), 0);
assert.equal(measure({ requests: [{}, { input: 3 }, {}] }), 3);
