import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseAction } from '../src/actions.js';
import { qwen4ToolAction, qwen4Tools, qwen4TurnMenu } from '../src/qwen4-tools.js';
import { appendSnapshot } from '../src/factory/agent-mode.js';
import { attachFollowUps, followUpController } from '../src/factory/swarm-followups.js';

function work(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bantam-add-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
const first='export function f() { return 0; }\n';
const file='one.mjs';
const update={kind:'supervisor',milestone:2,appendTo:file};
const reply=(args, name='append_javascript')=>({choices:[{finish_reason:'tool_calls',
  message:{tool_calls:[{function:{name,arguments:JSON.stringify(args)}}]}}]});
const code='export const second = f;';
const adapt=(data,snap)=>qwen4ToolAction(data,['replace'],false,snap);

test('one explicit additive milestone uses ordinary exact replace, keeps original bytes and path', t=>{
  const dir=work(t);
  fs.writeFileSync(path.join(dir,file),first);
  const snap=appendSnapshot(dir,file,update,2);
  const action=adapt(reply({code}),snap);
  assert.deepEqual(JSON.parse(action),{a:'replace',p:file,old:first,new:first+'\n'+code});
  assert.deepEqual(parseAction(action).action,JSON.parse(action));
  assert.equal(fs.readFileSync(path.join(dir,file),'utf8'),first);
  assert.equal(qwen4ToolAction(reply({code}),['write_file'],false,snap),'');
  assert.equal(qwen4ToolAction(reply({code}),['replace']),'');
  assert.deepEqual(qwen4Tools(['write_file'],false,false,true),[]);
  assert.equal(qwen4Tools(['replace'],false,false,true)[0].function.name,'append_javascript');
});

test('reject malformed, stale and expanded additions, including an edit to another file', t=>{
  const dir=work(t);
  const target=path.join(dir,file);
  fs.writeFileSync(target,first);
  const snap=appendSnapshot(dir,file,update,2);
  for (const bad of [{code:'   '},{code, path:file},{code:'\0'},{code:42},{code:first+code},
                     {code:'a'.repeat(8193)},{code:'\ud800'}]) assert.equal(adapt(reply(bad),snap),'');
  assert.equal(adapt(reply({code},'write_file'),snap),'');
  const group=reply({code});
  group.choices[0].message.tool_calls.push({function:{name:'append_javascript',arguments:{code}}});
  assert.equal(adapt(group,snap),'');
  const cut=reply({code});
  cut.choices[0].finish_reason='length';
  assert.equal(adapt(cut,snap),'');
  fs.appendFileSync(target,'// external change');
  assert.equal(adapt(reply({code}),snap),'');
  fs.unlinkSync(target);
  assert.equal(adapt(reply({code}),snap),'');
});

test('never bind model text, a reloaded turn, an unowned input or an indirect file', t=>{
  const dir=work(t);
  const target=path.join(dir,file);
  fs.writeFileSync(target,first);
  for (const m of [null,{}, {...update,kind:'user'}, {...update,appendTo:'two.mjs'},
    {...update,appendTo:null}, {...update,milestone:1}])
    assert.equal(appendSnapshot(dir,file,m,2),null);
  assert.equal(appendSnapshot(dir,'../one.mjs',{...update,appendTo:'../one.mjs'},2),null);
  fs.linkSync(target,target+'.other');
  assert.equal(appendSnapshot(dir,file,update,2),null);
  fs.unlinkSync(target);
  fs.symlinkSync(target+'.other',target);
  assert.equal(appendSnapshot(dir,file,update,2),null);
  fs.unlinkSync(target);
  for (const data of ['','a'.repeat(8193),Buffer.from([0xff,0xef])]) {
    fs.writeFileSync(target,data);
    assert.equal(appendSnapshot(dir,file,update,2),null);
  }
});

test('only a new operator milestone can offer an addition, failed verification asks for a normal repair',async t=>{
  const dir=work(t);
  const json=path.join(dir,'requests.json');
  const owner={check:'base'};
  const byId=new Map([['one',owner]]);
  fs.writeFileSync(path.join(dir,'check.mjs'),'assert.equal(second(),0)');
  const request=append=>fs.writeFileSync(json,JSON.stringify({schema:1,requests:[
    {owner:'one',request:'Add second.',test:'check.mjs',append}]}));
  request('yes');
  assert.throws(()=>attachFollowUps(json,byId,'final'),/append must be boolean/);
  request(true);attachFollowUps(json,byId,'final');
  let pass=false;
  const ctl=followUpController({file,followUps:owner.followUps,emit() {},
    checkRevision:async()=>({pass,status:pass?'pass':'fail'})});
  const done=()=>ctl.inspectionBoundary({reason:'completion'});
  assert.equal((await done()).allowDone,false);
  assert.equal(ctl.drainInjections()[0].appendTo,file);
  assert.equal((await done()).allowDone,false);
  assert.equal(ctl.drainInjections()[0].appendTo,undefined);
  pass=true;
  assert.equal((await done()).allowDone,true);
});

test('native schema cache keeps the temporary function separate from ordinary replace',async t=>{
  const cache=new Map();
  t.mock.method(globalThis,'fetch',async (url,{body})=>{
    const args=JSON.parse(body);
    const hasTools=!args.chat_template_kwargs.tools;
    return {ok:true,json:async()=>({prompt:hasTools?'# Tools\n<tools>'+args.tools[0].function.name+'</tools><|im_end|>':'OK'})};
  });
  const query=add=>qwen4TurnMenu('http://127.0.0.1:1',['replace'],cache,true,false,add);
  assert.match(await query(true),/append_javascript/);
  assert.doesNotMatch(await query(false),/append_javascript/);
  assert.equal(cache.size,2);
});
