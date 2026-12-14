import assert from "node:assert/strict";
import { measure as calls } from "./calls.mjs";
import { measure as fresh } from "./fresh.mjs";
import { measure as cached } from "./cached.mjs";
import { measure as output } from "./output.mjs";
import { measure as peak } from "./peak.mjs";
import { measure as spare } from "./spare.mjs";
import { measure as cutoffs } from "./cutoffs.mjs";
import { measure as owners } from "./owners.mjs";

const profile = {
  requests: [
    { owner: "clock", input: 80, fresh: 18, hit: 62, output: 14, headroom: 92 },
    { owner: "label", input: 23, fresh: 15, hit: 8, output: 6, headroom: 0, outputLimit: true },
    { owner: "clock", fresh: null, hit: null, output: 5, headroom: null, outputLimit: true },
    { owner: "", input: null, output: null },
  ],
};
const before = structuredClone(profile);
assert.equal(calls(profile), 4, "calls");
assert.equal(fresh(profile), 33, "fresh");
assert.equal(cached(profile), 70, "cached");
assert.equal(output(profile), 25, "output");
assert.equal(peak(profile), 80, "peak");
assert.equal(spare(profile), 0, "spare");
assert.equal(cutoffs(profile), 2, "cutoffs");
assert.equal(owners(profile), 2, "owners");
assert.deepEqual(profile, before);
