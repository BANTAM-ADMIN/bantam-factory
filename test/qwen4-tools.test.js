import assert from 'node:assert/strict';
import test from 'node:test';
import { qwen4ToolAction, qwen4ToolMessages, qwen4Tools } from '../src/qwen4-tools.js';
import { ModelClient } from '../src/model.js';
import { parseAction } from '../src/actions.js';

const verbs = ['list_dir','read_file','write_file','shell','inspect','done'];
const prompt = '<|im_start|>system\nReasoning effort is set to off.<|im_end|>\n<|im_start|>system\nHonor local instructions.<|im_end|>\n<|im_start|>user\nTask: read x<|im_end|>\n<|im_start|>assistant\n<think></think>{"a":"read_file","p":"x"}<|im_end|>\n<|im_start|>user\n<observation>\nx contains data\n</observation><|im_end|>\n<|im_start|>user\nNew user instruction.<|im_end|>\n<|im_start|>assistant\n<think></think>';
const reply = (...calls) => ({choices:[{message:{tool_calls:calls.map(([name,args])=>({function:{name,arguments:JSON.stringify(args)}}))},finish_reason:'tool_calls'}]});

test('native messages preserve user steering and bind an observation to its actual function call', () => {
  const m=qwen4ToolMessages(prompt);
  assert.deepEqual(m.map(x=>x.role),['system','user','assistant','tool','user']);
  assert.deepEqual(JSON.parse(m[2].tool_calls[0].function.arguments),{path:'x'});
  assert.equal(m[2].tool_calls[0].id,m[3].tool_call_id);
  assert.equal(m[4].content,'New user instruction.');
});

test('native functions respect the current action mask and batch only allowed read operations', () => {
  const tools=qwen4Tools(verbs);
  assert.deepEqual(tools.map(t=>t.function.name),verbs);
  assert.deepEqual(tools[0].function.parameters.required,['path']);
  const batch=qwen4ToolAction(reply(['list_dir',{path:'.'}],['read_file',{path:'x',limit:3}]),verbs);
  assert.deepEqual(parseAction(batch).action,{a:'inspect',ops:[{a:'list_dir',p:'.'},{a:'read_file',p:'x',limit:3}]});
  assert.equal(qwen4ToolAction(reply(['write_file',{path:'x',content:'hello'}],['shell',{command:'pwd'}]),verbs),'');
  assert.equal(qwen4ToolAction(reply(['inspect',{ops:[{action:'search',pattern:'x'}]}]),verbs),'');
  const writes = reply(['write_file',{path:'a',content:'A'}],['write_file',{path:'b',content:'B'}]);
  assert.equal(qwen4ToolAction(writes,verbs),'');
  assert.deepEqual(parseAction(qwen4ToolAction(writes,[...verbs,'write_batch'])).action,
    {a:'write_batch',files:[{p:'a',content:'A'},{p:'b',content:'B'}]});
  assert.equal(qwen4ToolAction(reply(['shell',{command:'pwd'}]),['done']),'');
  assert.equal(qwen4ToolAction({choices:[{finish_reason:'length',message:{content:'partial'}}]},verbs),'');
});

test('Qwen4 native requests use the chat tool endpoint only for agent actions', () => {
  const client=new ModelClient({profile:'qwen4-native',endpoint:'http://127.0.0.1:8080',apiUrl:null});
  const req=client.buildRequest(prompt,{qwen4Native:{verbs,thinkMode:'off'}});
  const body=JSON.parse(req.body);
  assert.match(req.url,/\/v1\/chat\/completions$/);
  assert.equal(body.reasoning_effort,'none');
  assert.equal(body.messages[0].content,'Honor local instructions.');
  assert.equal(body.tools[0].function.name,'list_dir');
  assert.equal(client.buildRequest(prompt).url,'http://127.0.0.1:8080/completion');
  const always=JSON.parse(client.buildRequest(prompt,{qwen4Native:{verbs,thinkMode:'always'}}).body);
  assert.equal(always.reasoning_budget_tokens,4096);
});
