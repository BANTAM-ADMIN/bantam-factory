import test from 'node:test';
import assert from 'node:assert/strict';
import {extractImmutable} from '../src/logic/self-check.js';

test('freeze an interface without freezing a file explicitly retired by the same request',()=>{
  for (const request of [
    'Move tools.py into a package, without changing the public API or its behaviour: old imports must still work, and the flat tools.py must no longer exist.',
    'Refactor without modifying any behavior, and "legacy.py" must be removed.',
    'Do not alter function signatures and the old module `src/calls.py` must be deleted.',
    'Do not change the external interface, obsolete.js must be absent.',
    'Move into a package without changing observable output, and api.ts must no longer exist.',
    'Keep working without changing behaviour and the top-level module ./team.py must be removed.',
  ]) assert.equal(extractImmutable(request).mode,'none',request);
});

test('explicit file and test protections continue to apply',()=>{
  for(const request of [
    'Do not modify checks.py and the old module checks.py must be removed.',
    'Do not modify checks.py. Without changing the public API, checks.py must no longer exist.',
    'Do not change the API in checks.py, and checks.py must no longer exist.',
    'Do not change the API in checks.py, and old.py must no longer exist.',
    'Do not change the public interface, and checks.py must be preserved.',
    'Do not change the public API and checks.py.',
    'Without changing the interface, "legacy.py" must no longer exist, and do not change checks.py.',
    'Do not change the public API, and checks.py must not be removed.',
    'Do not modify checks.py or dataset.txt.',
    'Do not modify checks.py, but old.py must be deleted.',
    'Do not change settings, and checks.py must be removed.',
  ]) assert.ok(extractImmutable(request).forbidden.includes('checks.py'),request);
  const only=extractImmutable('Only edit account.py. Without changing public behavior, old.py must be removed.');
  assert.equal(only.mode,'exclusive');
  assert.deepEqual(only.editable,['account.py']);
  assert.equal(extractImmutable('Do not modify existing tests. Without changing the interface, test_old.py must be deleted.').preserveExistingTests,true);
  const same=extractImmutable('Without changing public behavior or existing tests, the old file four.py must be deleted.');
  assert.equal(same.preserveExistingTests,true);
  assert.deepEqual(same.forbidden,[]);
});

test('ordinary restrictions work across several clauses',()=>{
  const req='Do not change the API in common.py, and old.py must no longer exist, and do not modify x.json.';
  assert.deepEqual(extractImmutable(req).forbidden,['common.py','x.json']);
  assert.deepEqual(extractImmutable('Do not change behavior and old.py must be removed from the docs.').forbidden,['old.py']);
  assert.deepEqual(extractImmutable('Do not touch core.py; do not touch lib.py.').forbidden,['core.py','lib.py']);
});
