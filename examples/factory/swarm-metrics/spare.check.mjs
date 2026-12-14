import assert from "node:assert/strict";
import { measure } from "./spare.mjs";

assert.equal(measure({ requests: [] }), 0);
assert.equal(measure({ requests: [{ headroom: 4 }, { headroom: null }, { headroom: 9 }] }), 4);
