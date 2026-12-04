import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const { clockMinutes } = await import(pathToFileURL(resolve('clock.mjs')));
assert.equal(clockMinutes('09:05'), 545);
assert.equal(clockMinutes('00:00'), 0);
for (const text of ['9:05', '24:00', '23:60', ' 01:00', 0]) {
  assert.equal(clockMinutes(text), null);
}
