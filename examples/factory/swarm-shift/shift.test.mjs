import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const { summarizeShift } = await import(pathToFileURL(resolve('shift.mjs')));
assert.deepEqual(summarizeShift({ label: ' Nights ', start: '23:40', end: '00:10' }),
  { label: 'NIGHTS', minutes: 30 });
assert.deepEqual(summarizeShift({ label: 'a', start: '00:00', end: '00:00' }),
  { label: 'A', minutes: 0 });
assert.equal(summarizeShift({ label: 'a', start: '5:00', end: '06:00' }), null);
