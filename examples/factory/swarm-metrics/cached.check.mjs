import assert from "node:assert/strict";
import { measure } from "./cached.mjs";

assert.equal(measure({ requests: [] }), 0);
assert.equal(measure({ requests: [{ hit: 15 }, { hit: 29 }, {}] }), 44);
