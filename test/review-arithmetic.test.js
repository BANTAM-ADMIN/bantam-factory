import test from 'node:test';
import assert from 'node:assert/strict';
import {contradictoryReviewArithmetic as check} from '../src/review-arithmetic.js';

test('rejects a closed arithmetic contradiction, not correct or rounded arithmetic',()=>{
 assert.deepEqual(check('Derived: (3 * 40) + (2 * 15) - 10 = 100 units.'),[{expression:'(3 * 40) + (2 * 15) - 10',claimed:100,actual:140}]);
 assert.deepEqual(check('Derived: (3 * 40) + (2 * 15) - 10 = 140 units.'),[]);
 assert.deepEqual(check('0.1 + 0.2 = 0.3'),[]);
 assert.deepEqual(check('2 ** 3 = 8'),[]);
});
test('does not evaluate calls, symbolic expressions, nonfinite or ambiguous equations',()=>{
 for(const text of ['fn(2+3) = 9','x + 2*3 = 8','process.exit() = 1','1/0 = 3','2**9999 = 1','debug2*3 = 9','2*3 = 9items','state 1 = 2','x = 5'])assert.deepEqual(check(text),[],text);
});
test('literal diagnostics do not pretend to interpret nearby transformation prose',()=>{
 assert.equal(check('Raw sum: 3 * 40 + 20 = 100. An unrelated output is rounded.')[0].actual,140);
 assert.deepEqual(check('Compute (3 * 40) + 20 = 100.'),[{expression:'(3 * 40) + 20',claimed:100,actual:140}]);
});

test('consumes exponents, signed fractions and consecutive independent equations',()=>{
  assert.deepEqual(check('fee 2e+2 * .25 == -1 units, then (3-5) * -2 === 3'),[
    {expression:'2e+2 * .25',claimed:-1,actual:50},
    {expression:'(3-5) * -2',claimed:3,actual:4},
  ]);
  assert.equal(check('2*3=7, '.repeat(12)).length,4);
});

test('range checks with long endpoint numbers do not stall the agent before a later equation',async()=>{
  // A timeout in the same event loop cannot interrupt a stalled RegExp.
  const {spawnSync}=await import('node:child_process');
  const url=new URL('../src/review-arithmetic.js',import.meta.url);
  const script="import {contradictoryReviewArithmetic as check} from "+JSON.stringify(url.href)+";"+
    "const text='9007199254740991-9007199254740993 invalid. '.repeat(330)+'Total 5*8=30';"+
    "console.log(JSON.stringify(check(text)));";
  const p=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',timeout:4000});
  assert.equal(p.status,0,p.error?.message||p.stderr);
  assert.deepEqual(JSON.parse(p.stdout),[{expression:'5*8',claimed:30,actual:40}]);
});
