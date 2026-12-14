import assert from "node:assert/strict";
import { measure } from "./peak.mjs";

assert.equal(measure({ requests: [] }), 0);
assert.equal(measure({ requests: [{ input: 11 }, { input: 45 }, { input: 2 }] }), 45);
