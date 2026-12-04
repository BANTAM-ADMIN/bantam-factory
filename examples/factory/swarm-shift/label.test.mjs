import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const { normalizeLabel } = await import(pathToFileURL(resolve('label.mjs')));
assert.equal(normalizeLabel(' north\t unit '), 'NORTH UNIT');
assert.equal(normalizeLabel('🌵'.repeat(18)), '🌵'.repeat(18));
for (const text of ['x'.repeat(19), '  ', null]) {
  assert.equal(normalizeLabel(text), null);
}
