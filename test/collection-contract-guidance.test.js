import test from 'node:test';
import assert from 'node:assert/strict';
import { collectionContractGuidance as guide, collectionEditHint } from '../src/collection-contract-guidance.js';
import { buildPrompt } from '../src/prompt.js';
import { buildContractStateAuditPrompt } from '../src/contract-state-audit.js';
import { prematureDoneObjection } from '../src/done-guard.js';

const compare = 'Compare two multisets of components in stock.py. Keep repeated parts.';
const nullable = 'Merge two maps. A missing key means delete. Null is a valid entry.';
const worker = (task, options = {}) => buildPrompt({task, env: 'work', turns: [], ...options});

test('frequency guidance covers shared elements and stays language specific', () => {
  assert.match(guide(compare), /shared keys/);
  assert.match(guide(compare), /Counter/);
  assert.doesNotMatch(guide('Compute the difference between two multisets in Go.'), /Python|Counter/);
  assert.match(guide('Compute the difference between two multisets in Go.'), /frequencies/);
});

test('explicit null and absence contrast survives prompt assembly', () => {
  for (const task of [nullable, 'Missing fields delete old properties. None is a real value.']) {
    assert.match(guide(task), /sentinel/);
    assert.match(worker(task, {nativeTools:true}), /stored null/);
  }
});

test('ordinary tasks and unsupported interpretations get no extra advice', () => {
  for(const task of [undefined, {}, '', 'Compare two sets', 'Render a multiset as a graph',
      'Delete a missing key when None is not valid.', 'Find null pointers in a map.',
      'Return the default for missing keys or null values.', 'x'.repeat(12000) + ' ' + compare]) {
    assert.equal(guide(task), '');
  }
  assert.doesNotMatch(worker(compare, {interactive:true}), /Collection checks/);
});

test('guidance is bounded, shared by the reviewer and worker and separate from receipts', () => {
  for (const task of [compare, nullable, compare+' '+nullable]) {
    const note=guide(task);
    assert.ok(note.length > 0 && note.length < 600);
    assert.doesNotMatch(note, /report\.json|shipment|B41[67]|preview\.json|chapter/i);
    for(const prompt of [worker(task), worker(task,{extensionTrajectory:true,nativeTools:true}),
        buildContractStateAuditPrompt({task,documents:[],sources:[]})]) {
      assert.equal(prompt.split(note).length,2);
      assert.doesNotMatch(prompt,/READ-ONLY STATEFUL STREAM CONTRACT AUDIT/);
    }
  }
});

test('a stale check calls for a separate check without relaxing evidence', () => {
  const pass = generation => ({action:{a:'shell',c:'npm test'},verificationEvidence:{
    schema:1, source:'shell', command:'npm test', configuredCommand:'npm test', generation, exitCode:0, status:'pass'
  }});
  const opts={workspaceGeneration:2};
  assert.match(prematureDoneObjection([pass(1)],0,opts), /check by itself/);
  assert.equal(prematureDoneObjection([pass(1),pass(2)],0,opts),null);
});

test('counter iteration is advisory only and distinguishes expanded output', () => {
  const hint = content => collectionEditHint(compare, {a:'write_file',p:'stock.py',content});
  const setup = 'from collections import Counter\nleft = Counter(x)\nright = Counter(y)\n';
  assert.match(hint(setup+'counts = sorted(left - right)'),/distinct key once/);
  assert.match(hint('x,y = Counter(a), Counter(b)\nz=list(y-x)'),/greater than one/);
  assert.equal(hint(setup+'values = sorted((left - right).elements())'), '');
  assert.equal(hint('# sorted(left - right)\nvalues = sorted(left - right)'), '');
  assert.equal(hint(setup+'# list(left - right)'), '');
  assert.equal(hint('x,y = Counter(a), other(b)\nz=sorted(x-y)'), '');
});
test('set subtraction only prompts a review on an explicit multiset comparison', () => {
  const action = {a:'patch',edits:[{p:'items.py',new:'return set(previous) - set(current)'}]};
  assert.match(collectionEditHint(compare,action), /partial shortage/);
  assert.equal(collectionEditHint('Compute a set difference.',action),'');
  assert.equal(collectionEditHint(compare,{a:'read_file',p:'items.py'}),'');
});
