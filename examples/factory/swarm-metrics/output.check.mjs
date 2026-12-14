import assert from "node:assert/strict";
import { measure } from "./output.mjs";

assert.equal(measure({ requests: [] }), 0);
assert.equal(measure({ requests: [{ output: 4 }, { output: 15 }, {}] }), 19);
