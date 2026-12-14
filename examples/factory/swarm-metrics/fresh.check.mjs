import assert from "node:assert/strict";
import { measure } from "./fresh.mjs";

assert.equal(measure({ requests: [] }), 0);
assert.equal(measure({ requests: [{ fresh: 10 }, { fresh: null }, { fresh: 12 }] }), 22);
