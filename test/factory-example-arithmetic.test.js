import assert from 'node:assert/strict';
import test from 'node:test';
import { blindExample, calculate, reviewNumbers } from '../src/factory/example-arithmetic.js';

test('bounded formulas permit only finite arithmetic and explicit one-argument operations',()=>{
  assert.equal(calculate('round(7400*875/10000)'),648);
  assert.equal(calculate('Math.round(1 * 50 / 10000)'),0);
  assert.equal(calculate('(3+2)*(-7) + abs(-4)'),-31);
  for (const formula of ['0/0','1/0','x','globalThis.process.exit(0)','Math["round"](0)',
      'Math.ceil(1,2)','new Date()', '(1,2)','1n','() => 2','x=4','1e308*1e308','()',
      '1); throw 42; (1','1'.repeat(257)]) {
    assert.throws(()=>calculate(formula));
  }
});

test('a blinded example hides comments and numbers without touching the inputs',()=>{
  const raw='const a=12; /* a hidden hint */ assert.strictEqual(api.tax(a,20), 999);\n'
    +'// more hints\nassert.equal(api.f(1), 789); assert.throws(()=>api.f(-1),RangeError);';
  const mask=blindExample(raw);
  assert.doesNotMatch(mask.script,/hint|999|789/);
  assert.match(mask.script,/api.tax\(a,20\), result_1/);
  assert.match(mask.script,/api.f\(1\), result_2/);
  assert.match(mask.replace([4,8]),/assert.throws/);
  assert.doesNotMatch(mask.replace([4,8]),/hint|999|789/);
  assert.equal(blindExample('assert.equal(api.test("hello"),"world");'),null);
});

test('a proposed numeric correction requires agreement before any candidate exists',async()=>{
  const item={id:"taxes",script:"// falsely round to 9\nassert.equal(api.tax(1,50),9);"};
  const requests=[];
  const planner={contextTokens:4096,async generate({messages}){
    const input=JSON.parse(messages[1].content);
    assert.doesNotMatch(input.script,/falsely|,9/);
    requests.push(input);
    return {finish:"stop",content:JSON.stringify({result_1:"round(1*50/10000)"})};
  }};
  const reviewed=await reviewNumbers(planner,item,"Round to the nearest cent.",null,"auto");
  assert.equal(requests.length,2);
  assert.equal(reviewed.verdict,'repair');
  assert.match(reviewed.script,/tax\(1,50\),0/);
  assert.deepEqual(requests[0],requests[1]);
  for(const answer of ['9','?','7']) {
    let attempt=0;
    const other={...planner,async generate(){return {finish:'stop',content:JSON.stringify({result_1:attempt++?answer:'0'})};}};
    await assert.rejects(reviewNumbers(other,item,'task',null,'auto'),/unresolved/);
  }
});
