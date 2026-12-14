import assert from "node:assert/strict";
import { measure } from "./owners.mjs";

assert.equal(measure({ requests: [] }), 0);
assert.equal(measure({ requests: [{ owner: "a" }, { owner: "b" }, { owner: "a" }, {}] }), 2);
