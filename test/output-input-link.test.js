import test from "node:test";
import assert from "node:assert/strict";
import { requiredOutputPaths } from "../src/logic/missing-outputs.js";

test("a named source after the requested file is not a second output", () => {
  for (const task of [
    "Write out.json for original.json. Do not edit original.json.",
    "Create `out.json` from the input file `archive/input.json`.",
    "Save 'out.json' using 'template.yaml' and leave the data intact.",
  ]) assert.deepEqual(requiredOutputPaths(task), ["out.json"]);
});

test("lists, separate requests and standalone paths remain obligations", () => {
  for (const task of [
    "Write out.json and other.json.",
    "Write out.json for sample.csv and then write other.json.",
    "Write out.json from source.csv. Also create other.json.",
    "Save these files:\n- out.json\n- other.json",
    "Write out.json for today, and other.json for tomorrow.",
  ]) assert.deepEqual(requiredOutputPaths(task), ["out.json","other.json"]);
});
