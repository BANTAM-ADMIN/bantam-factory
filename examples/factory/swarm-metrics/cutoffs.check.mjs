import assert from "node:assert/strict";
import { measure } from "./cutoffs.mjs";

assert.equal(measure({ requests: [] }), 0);
assert.equal(measure({ requests: [{ outputLimit: true }, { outputLimit: false }, {}] }), 1);
