#!/usr/bin/env node
// Run from the candidate workspace with BANTAM_CALLER_CASES set to a JSON array.
// This file runs inside the verifier. Only an error originating in the
// unchanged dependency on the baseline establishes a preservation obligation.
import path from "node:path";
import { pathToFileURL } from "node:url";
import { writeSync } from "node:fs";

const cases = JSON.parse(process.env.BANTAM_CALLER_CASES);
const baseline = process.env.BANTAM_CALLER_BASELINE === "1";
const url = file => pathToFileURL(path.resolve(file)).href;
const inputs = {
  array: () => [], function: () => () => {}, string: () => "", number: () => 0,
  boolean: () => false, default: () => undefined, probe: test => test.value,
};
async function observe(test, useDefault) {
  let mod;
  try { mod = await import(url(test.file)); } catch { return null; }
  if (typeof mod[test.name] !== "function") return null;
  const args = test.args.map(shape => useDefault && shape === "probe" ? undefined : inputs[shape](test));
  let channel = "throw";
  let timer;
  try {
    const outcome = mod[test.name](...args);
    channel = "reject";
    const pending = Symbol();
    if (await Promise.race([outcome, new Promise(resolve => { timer = setTimeout(resolve, 250, pending); })]) === pending) return null;
    return { channel: "return", error: null, site: null };
  } catch (error) {
    const frame = String(error?.stack ?? "").split("\n").find(line => /^\s*at /.test(line));
    const origin = url(test.dependency) + ":";
    const index = frame?.lastIndexOf(origin) ?? -1;
    const site = index < 0 ? null : frame.slice(index + origin.length).match(/^(\d+:\d+)\)?$/);
    return { channel, error: typeof error?.name === "string" ? error.name : null, site: site?.[1] ?? null };
  } finally { clearTimeout(timer); }
}
const rows = [];
const controls = new Map();
for (const test of cases) {
  const key = JSON.stringify([test.file, test.name, test.args]);
  if (baseline && !controls.has(key)) controls.set(key, await observe(test, true));
  rows.push(!baseline || controls.get(key)?.channel === "return" ? await observe(test, false) : null);
}
writeSync(1, "BANTAM_CALLER_RESULT " + JSON.stringify(rows) + "\n");
process.exit(0);
