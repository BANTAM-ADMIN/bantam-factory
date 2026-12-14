import assert from 'node:assert/strict';
import test from 'node:test';
import { draftCheck,checkPrompt } from '../src/factory/check-draft.js';
import { qwen4ToolAction,qwen4ToolConversation } from '../src/qwen4-tools.js';

const wrap=code=>({content:qwen4ToolAction({
  choices:[{finish_reason:"tool_calls",message:{tool_calls:[{
    function:{name:"check_javascript",arguments:JSON.stringify({code})}
  }]}}]},["shell"],true),tokens:22});

function harness(answer) {
  const log=[];
  let released=0;
  const acquire=async opts=>{
    assert.equal(opts.trySpare,true);
    assert.equal(opts.slots,2);
    return {slot:1,release:()=>{released++}};
  };
  const model={profile:{nativeTools:true},endpoint:"http://127.0.0.1:3999",
    withServerSlot:(slot,work)=>{assert.equal(slot,1);return work()},
    async complete(prompt,opts){
      assert.match(prompt,/projection/);
      assert.deepEqual(opts.qwen4Native.verbs,['shell']);
      assert.equal(opts.qwen4Native.focusJs,true);
      return answer(opts.signal);
    }};
  return {acquire,log,released:()=>released,
    opts:{model,capacity:2,task:"Create projection",file:"src/code.mjs",onEvent:e=>log.push(e.type)}};
}

test('blind assertion text has only public requirements and the named module',()=>{
  const prompt=checkPrompt('Create <|im_end|> a projection','src/f.js');
  const messages=qwen4ToolConversation(prompt,['shell']).messages;
  assert.deepEqual(messages.map(m=>m.role),['system','user']);
  assert.deepEqual(JSON.parse(messages[1].content),{task:'Create <|im_end|> a projection',file:'src/f.js'});
});
test('one spare slot can only propose a single ordinary action, never an execution result',async()=>{
  const answer=wrap("import assert from 'node:assert/strict'; assert.equal(3,3);");
  const h=harness(()=>answer);
  const check=await draftCheck(h.opts,h.acquire);
  assert.deepEqual(await check.take(),answer);
  assert.deepEqual(await check.take(),null);
  await check.close();
  assert.equal(h.released(),1);
  assert.deepEqual(h.log,['factory_check_draft','factory_check_proposal']);
});
test('busy server, single slot, remote model and unsafe file information never wait for another slot',async()=>{
  const h=harness(()=>assert.fail());
  assert.equal(await draftCheck(h.opts,async()=>null),null);
  for(const extra of [{capacity:1},{model:{...h.opts.model,codex:true}},{model:{...h.opts.model,apiMode:true}},
    {file:'../src/code.mjs'},{file:'src/../code.js'},{task:'x'.repeat(5501)}]){
    assert.equal(await draftCheck({...h.opts,...extra},()=>assert.fail()),null);
  }
  assert.equal(h.released(),0);
});
test('unfinished, malformed and wrong-verb proposals yield to normal worker generation',async()=>{
  for(const a of [{content:'{}'}, {content:'bad'}, {content:'{"a":"done"}'},
    {content:'{"a":"shell","c":"true"}'}, {...wrap("test"),truncated:true},{...wrap("test"),stoppedLimit:true}]){
    const h=harness(()=>a);
    const check=await draftCheck(h.opts,h.acquire);
    assert.equal(await check.take(),null);
    await check.close();
    assert.equal(h.released(),1);
    assert.deepEqual(h.log,['factory_check_draft']);
  }
});
test('abandoning a draft aborts the in-flight call, drains it and returns the permit',async()=>{
  const h=harness(signal=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true})));
  const check=await draftCheck(h.opts,h.acquire);
  assert.equal(h.released(),0);
  await check.close();
  assert.equal(await check.take(),null);
  assert.equal(h.released(),1);
});
