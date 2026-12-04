import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const { summarizeShift } = await import(pathToFileURL(resolve('shift.mjs')));
const row = Object.freeze({ label: '  west\n  bay  ', start: '23:59', end: '00:00' });
assert.deepEqual(summarizeShift(row), { label: 'WEST BAY', minutes: 1 });
assert.deepEqual(summarizeShift({ ...row, start: '00:00', end: '23:59' }),
  { label: 'WEST BAY', minutes: 1439 });
assert.deepEqual(summarizeShift({ ...row, label: '🌵'.repeat(18) }),
  { label: '🌵'.repeat(18), minutes: 1 });
for (const invalid of [null, [], 7, {}, { ...row, label: '🌵'.repeat(19) }, { ...row, end: '12:35 ' }]) {
  assert.equal(summarizeShift(invalid), null);
}
