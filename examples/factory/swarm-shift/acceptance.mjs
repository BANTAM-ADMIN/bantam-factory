import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const { clockMinutes } = await import(pathToFileURL(resolve("clock.mjs")));
const { normalizeLabel } = await import(pathToFileURL(resolve("label.mjs")));
const { summarizeShift } = await import(pathToFileURL(resolve("shift.mjs")));

function clock(minutes) {
  return [Math.floor(minutes / 60), minutes % 60].map(n => String(n).padStart(2, "0")).join(":");
}

test("every starting minute, with shifts on both sides of midnight", () => {
  for (let start = 0; start < 1440; start++) {
    assert.equal(clockMinutes(clock(start)), start);
    // 47 is coprime to 1440, so this also covers every duration.
    const minutes = (start * 47) % 1440;
    const row = Object.freeze({
      label: " 𐐀 \n ß  ", start: clock(start), end: clock((start + minutes) % 1440),
    });
    assert.deepEqual(summarizeShift(row), { label: "𐐀 SS", minutes });
  }
});

test("reject invalid times and measure the normalized label in code points", () => {
  for (const bad of ["0:00", "24:00", "23:60", " 07:30", "12:00\n", "12.00", "8:1", 800, null, {}]) {
    assert.equal(clockMinutes(bad), null);
    assert.equal(summarizeShift({ label: "a", start: "00:00", end: bad }), null);
    assert.equal(summarizeShift({ label: "a", start: bad, end: "00:00" }), null);
  }
  for (const label of ["😁".repeat(19), "", null, [], 23, " ß".repeat(9), "  "]) {
    assert.equal(normalizeLabel(label), null);
    assert.equal(summarizeShift({ label, start: "10:00", end: "12:00" }), null);
  }
  assert.equal(normalizeLabel("😁".repeat(16) + "ß"), "😁".repeat(16) + "SS");
});
