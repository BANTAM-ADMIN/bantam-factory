import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {missingOutputsObjection, requiredOutputPaths} from '../src/logic/missing-outputs.js';

test('API references do not turn file operands into requested outputs', () => {
  for (const verb of ['generate', 'dump', 'write', 'save', 'store', 'produce', 'create', 'emit', 'export']) {
    const task = 'Replace invoice.' + verb + '() using rules.py, retaining behavior.';
    assert.deepEqual(requiredOutputPaths(task), [], task);
    assert.deepEqual(requiredOutputPaths('Change ' + verb + '() in rules.py.'), []);
  }
  assert.deepEqual(requiredOutputPaths('Call invoice.write() and save billing.json.'), ['billing.json']);
  assert.deepEqual(requiredOutputPaths('Generate a list (invoice.csv) for delivery.'), ['invoice.csv']);
  assert.deepEqual(requiredOutputPaths('Produce a file called rates.txt. Save (summary.txt) as well.'), ['rates.txt','summary.txt']);
});

test('deletion operands in the same clause and grouped paths do not become deliverables', () => {
  for (const task of [
    'Create payments.js and delete obsolete.js.',
    'Remove the vendored module `compat.py` and write payments.js.',
    'After deleting old.js, produce payments.js.',
    'Write payments.js without deleting data.json.',
    'Write payments.js then unlink "tmp/scratch.js".',
    'Remove "a.js", "b.js", and "c.js" and save payments.js.',
    'Save payments.js after removing the obsolete files one.js and two.js.',
    'Remove the file `a.js` and create payments.js.',
    'Migrate ledger.generate() to the new library and delete billing.py. First write payments.js.',
  ]) assert.deepEqual(requiredOutputPaths(task), ['payments.js'], task);
});

test('a later creation or separate required path still counts', () => {
  for (const [task,expected] of [
    ['Remove before.py and write before.py from scratch.', ['before.py']],
    ['Write a.md, delete b.md and write c.md.', ['a.md','c.md']],
    ['Write a.md and b.md after deleting c.md.', ['a.md','b.md']],
    ['Remove the folder and write all these files:\n- first.md\n- second.md', ['first.md','second.md']],
    ['Write a deletion report in events.json.', ['events.json']],
    ['Delete a.py and write b.py and c.py.', ['b.py','c.py']],
    ['Remove stale entries and write table.csv.', ['table.csv']],
    ['Write remove.json and delete.json.', ['remove.json','delete.json']],
    ['Write outcomes.json while preserving file names.', ['outcomes.json']],
  ]) assert.deepEqual(requiredOutputPaths(task),expected,task);
});

test('a deleted module stays absent and the requested migration record is still required', t => {
  const workspace=fs.mkdtempSync(path.join(os.tmpdir(),'bantam-retired-output-'));
  t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));
  const task='Refactor ledger.generate() without changing its values, delete legacy.py, then write change.md.';
  const check=()=>missingOutputsObjection([],0,{workspace,task});
  assert.deepEqual(requiredOutputPaths(task),['change.md']);
  assert.match(check(),/change.md \(missing\)/);
  fs.writeFileSync(path.join(workspace,'change.md'),'Replaced the old renderer.\n');
  assert.equal(check(),null);
  assert.equal(fs.existsSync(path.join(workspace,'legacy.py')),false);
  fs.writeFileSync(path.join(workspace,'change.md'),'');
  assert.match(check(),/change.md \(empty\)/);
});
