import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectionContractGuidance as guide, collectionEditHint } from '../src/collection-contract-guidance.js';
import { buildPrompt } from '../src/prompt.js';
import { buildContractStateAuditPrompt } from '../src/contract-state-audit.js';
import { runAgent } from '../src/agent.js';

const tally = 'Write a SQL query. Count enrolled students with at least one visit. Sum credits for those students.';
const lexer = 'Parse quoted tokens. Trim padding. Keep quoted and escaped spaces.';
const cases = [[tally, 'ON s.key = q.key'], [lexer, 'even outside quotes']];

test('only explicit dependencies and literal whitespace get boundary checks', () => {
  for (const task of [
    'SQL query to count students and sum all credits.',
    'Compute a total for those with at least one visit using JavaScript.',
    'SQL to count users having at least one visit and sum unrelated credits.',
    'Remove duplicate quotes. Preserve escaped commas.',
    'Convert quoted fields without trimming. Keep spaces inside quotes.',
    'Trim plain strings and preserve escaped spaces.',
    'x'.repeat(12000) + lexer,
  ]) assert.equal(guide(task), '', task);
});

test('the same short hint appears once in a worker and once in a fresh review', () => {
  for (const [task, signal] of cases) {
    const note = guide(task);
    assert.ok(note.includes(signal) && note.length < 320);
    const opts = { task, env: 'local', turns: [], nativeTools: true, extensionTrajectory: true };
    for (const prompt of [
      buildPrompt(opts),
      buildContractStateAuditPrompt({ task, documents: [], sources: [] }),
    ]) assert.equal(prompt.split(note).length, 2);
    assert.equal(buildPrompt({ ...opts, interactive: true }).includes(signal), false);
  }
});

for (const [task, signal] of cases) {
  test('dispatcher retains the boundary in the first task turn: ' + signal, async t => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'bantam-boundary-'));
    t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
    const prompts = [];
    fs.writeFileSync(path.join(workspace, 'notes.md'), 'Sample input');
    const result = await runAgent({
      task, workspace, model: { assistantPrefill: '', actTemperature: null, async complete(prompt) {
        prompts.push(String(prompt));
        return { content: JSON.stringify({ a: 'read_file', p: 'notes.md' }), tokens: 1, stoppedEos: true, stoppedLimit: false, timings: {} };
      } },
      maxTurns: 1, maxInvalidPerTurn: 0, useGrammar: true, interactive: false,
      grounding: false, shellSandbox: 'host', completionAudit: false,
      stateAudit: 'off', contractStateAudit: 'off', diagnoseStuckTests: false,
      testFocus: false, regressionGuard: false,
    });
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].split(signal).length, 2);
    assert.equal(result.turns[0].action.a, 'read_file');
    assert.equal(result.reachedDone, false);
    assert.equal(result.turns[0].verificationEvidence?.status === 'pass', false);
  });
}

const sql = [
  'SELECT count(distinct v.student_id), sum(p.credit) FROM class c',
  'LEFT JOIN visits v ON v.student_id = c.id',
  'LEFT JOIN (SELECT student_id, sum(points) credit FROM points GROUP BY student_id) AS p ON p.student_id = c.id',
  'GROUP BY c.id',
].join('\n');

test('a sibling join can include an amount for a key never counted', () => {
  const hint = content => collectionEditHint(tally, { a: 'write_file', p: 'score.sql', content });
  assert.match(hint(sql), /p\.student_id = v\.student_id/);
  assert.match(hint(sql.replace('v.student_id = c.id','c.id = v.student_id')), /secondary sum/);
  assert.match(hint(sql.replace('GROUP BY c.id', 'LEFT OUTER JOIN extras x ON c.id=x.student GROUP BY c.id')
    .replace('sum(p.credit)', 'sum(p.credit) + sum(x.points)')), /p\.student_id = v\.student_id, x\.student = v\.student_id/);
  assert.match(hint(sql.replace('distinct v.student_id','distinct CASE WHEN v.student_id IS NOT NULL THEN c.id END')), /secondary sum/);
  assert.match(hint(sql.replace('distinct v.student_id', 'distinct c.id')), /parents without qualifying rows/);
  for (const variant of [
    sql.replace('p.student_id = c.id', 'p.student_id = v.student_id'),
    sql.replace('p.student_id = c.id', 'p.student_id = c.id AND v.student_id IS NOT NULL'),
    sql.replace('sum(p.credit)', 'sum(CASE WHEN v.student_id IS NOT NULL THEN p.credit END)'),
    sql.replace('sum(p.credit)', 'sum(p.credit) FILTER (WHERE v.student_id IS NOT NULL)'),
    sql.replace('GROUP BY c.id', 'WHERE v.student_id IS NOT NULL GROUP BY c.id'),
    sql.replace('LEFT JOIN visits', 'JOIN visits'),
    sql.replace('LEFT JOIN visits v ON v.student_id = c.id', '-- LEFT JOIN visits v ON v.student_id = c.id'),
    'SELECT * FROM (' + sql + ') results',
    'SELECT 1; ' + sql,
    ' '.repeat(64000) + sql,
  ]) assert.equal(hint(variant), '', variant.slice(0, 100));
  assert.equal(collectionEditHint('Show all totals in SQL.', { a:'write_file',p:'score.sql',content:sql }), '');
  assert.equal(collectionEditHint(tally, { a:'write_file',p:'guide.md',content:sql }), '');
});

test('dispatcher appends a local review to the accepted write without changing the file', async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'bantam-aggregate-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const actions = [{ a:'write_file',p:'score.sql',content:sql }, { a:'read_file',p:'score.sql' }];
  const prompts = [];
  const result = await runAgent({
    task:tally, workspace, model: { assistantPrefill:'',actTemperature:null,async complete(prompt) {
      prompts.push(String(prompt));
      return { content:JSON.stringify(actions.shift()),tokens:1,stoppedEos:true,stoppedLimit:false,timings:{} };
    } },
    maxTurns:2,maxInvalidPerTurn:0,useGrammar:true,interactive:false,
    grounding:false,shellSandbox:'host',completionAudit:false,
    stateAudit:'off',contractStateAudit:'off',diagnoseStuckTests:false,
    testFocus:false,regressionGuard:false,
  });
  assert.equal(prompts.length, 2);
  assert.match(result.turns[0].observation, /aggregate review/);
  assert.match(prompts[1], /p\.student_id = v\.student_id/);
  assert.equal(fs.readFileSync(path.join(workspace,'score.sql'),'utf8'),sql);
  assert.equal(result.reachedDone, false);
});

test('distinct key counts do not imply summing only distinct values', () => {
  const content = sql.replace('sum(p.credit)', 'sum(distinct p.credit)').replace('p.student_id = c.id', 'p.student_id = v.student_id');
  const write = { a: 'write_file', p: 'tally.sql', content };
  assert.match(collectionEditHint(tally, write), /equal totals/);
  assert.equal(collectionEditHint(tally + ' Use SUM(DISTINCT credit).', write), '');
  assert.equal(collectionEditHint(tally, { ...write, content: content.replace('distinct p.credit', 'p.credit') }), '');
});
