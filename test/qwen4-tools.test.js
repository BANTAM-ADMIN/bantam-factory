import assert from 'node:assert/strict';
import test from 'node:test';
import { qwen4ToolAction, qwen4ToolIssue, qwen4ToolMessages, qwen4Tools } from '../src/qwen4-tools.js';
import { ModelClient } from '../src/model.js';
import { parseAction } from '../src/actions.js';

const verbs = ['list_dir','read_file','write_file','shell','inspect','done'];
const prompt = '<|im_start|>system\nReasoning effort is set to off.<|im_end|>\n<|im_start|>system\nHonor local instructions.<|im_end|>\n<|im_start|>user\nTask: read x<|im_end|>\n<|im_start|>assistant\n<think></think>{"a":"read_file","p":"x"}<|im_end|>\n<|im_start|>user\n<observation>\nx contains data\n</observation><|im_end|>\n<|im_start|>user\nNew user instruction.<|im_end|>\n<|im_start|>assistant\n<think></think>';
const reply = (...calls) => ({choices:[{message:{tool_calls:calls.map(([name,args])=>({function:{name,arguments:JSON.stringify(args)}}))},finish_reason:'tool_calls'}]});

test('native shell tells the model where commands start without rewriting them', () => {
  for (const lean of [true, false]) {
    const tool = qwen4Tools(['shell'], lean)[0].function;
    const { properties, required } = tool.parameters;
    assert.match(properties.command.description, /workspace root.*relative paths/);
    assert.deepEqual(required, ['command']);
    assert.equal(properties.command.minLength, 1);
  }
  for (const command of ['python -m unittest', 'cd src && ls', 'cd /tmp && ls']) {
    // Preserve the actual request so the executor still applies the workspace guard.
    const raw = qwen4ToolAction(reply(['shell', { command }]), ['shell']);
    assert.deepEqual(JSON.parse(raw), { a: 'shell', c: command });
  }
});

test('directory listings accept the native empty-root spelling while file paths stay required', () => {
  const tools = qwen4Tools(verbs);
  assert.equal(tools[0].function.parameters.properties.path.minLength, 1);
  assert.match(tools[0].function.parameters.properties.path.description, /workspace root/);
  assert.deepEqual(parseAction(qwen4ToolAction(reply(['list_dir', { path: '' }]), verbs)).action, { a: 'list_dir', p: '.' });
  const nested = reply(['inspect', { ops: [{ action: 'list_dir', path: '' }, { action: 'read_file', path: 'a' }] }]);
  assert.equal(parseAction(qwen4ToolAction(nested, verbs)).action.ops[0].p, '.');
  assert.equal(parseAction(qwen4ToolAction(reply(['read_file', { path: '' }]), verbs)).ok, false);
});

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
  assert.ok(body.messages[0].content.startsWith('Honor local instructions.'));
  assert.equal(body.parallel_tool_calls,false);
  assert.match(body.messages[0].content,/one top-level function/);
  assert.match(body.messages[0].content,/call inspect once/);
  assert.equal(body.tools[0].function.name,'list_dir');
  assert.equal(client.buildRequest(prompt).url,'http://127.0.0.1:8080/completion');
  const always=JSON.parse(client.buildRequest(prompt,{qwen4Native:{verbs,thinkMode:'always'}}).body);
  assert.equal(always.reasoning_budget_tokens,4096);
});

test('action-only native turns require a tool call while terminal turns allow text', () => {
  const client = new ModelClient({profile:'qwen4-native',endpoint:'http://127.0.0.1:8080',apiUrl:null});
  for (const [available, choice] of [[['shell','read_file'],'required'], [['shell','done'],'auto'], [['respond'],'auto']]) {
    const request = client.buildRequest(prompt,{qwen4Native:{verbs:available,thinkMode:'auto'}});
    const body = JSON.parse(request.body);
    assert.equal(body.tool_choice, choice);
    assert.deepEqual(body.tools.map(tool => tool.function.name), available);
  }
});

test('mixed list and query calls report the rejected group and the request describes legal batching', () => {
  const allowed = ['list_dir','read_file','query','inspect'];
  const mixed = reply(['list_dir',{path:'.'}],['query',{query:'help'}]);
  assert.equal(qwen4ToolAction(mixed,allowed),'');
  assert.match(qwen4ToolIssue(mixed,allowed), /list_dir \+ query/);
  const instructions = qwen4ToolMessages(prompt,allowed)[0].content;
  assert.match(instructions,/Call query on its own turn/);
  assert.deepEqual(instructions.match(/ops drawn from: ([^.]+)/)[1].split(", ").sort(), ["list_dir","read_file"]);
  assert.doesNotMatch(instructions,/write_batch/);
  const one = reply(['inspect',{ops:[{action:'list_dir',path:'.'},{action:'read_file',path:'example.txt'}]}]);
  assert.deepEqual(parseAction(qwen4ToolAction(one,allowed)).action, {a:'inspect',ops:[{a:'list_dir',p:'.'},{a:'read_file',p:'example.txt'}]});
  assert.match(qwen4ToolIssue(reply(['shell',{command:'pwd'}]),allowed),/shell is unavailable/);
});

test('extension history replays a native tool receipt only on its original prompt prefix', () => {
  const client = new ModelClient({profile: 'qwen4-native', endpoint: 'http://127.0.0.1:8080', apiUrl: null});
  const history = new Map();
  const options = {qwen4Native: {verbs, thinkMode: 'auto', history}};
  const first = prompt.slice(0, prompt.indexOf('<think></think>')) + '<think>';
  const request = client.buildRequest(first, options);
  const receipt = {
    role: 'assistant', content: '', reasoning_content: 'Inspect x first.',
    tool_calls: [{id: 'server-42', type: 'function', function: {name: 'read_file', arguments: '{ "path": "x" }'}}],
  };
  history.set(request.qwen4Prefix, {action: '{"a":"read_file","p":"x"}', message: receipt});
  const next = JSON.parse(client.buildRequest(prompt, options).body);
  assert.equal(next.chat_template_kwargs.preserve_thinking, true);
  assert.deepEqual(next.messages.find(m => m.role === 'assistant'), receipt);
  assert.equal(next.messages.find(m => m.role === 'tool').tool_call_id, 'server-42');
  const changed = JSON.parse(client.buildRequest(prompt.replace('Task: read x', 'Task: read y'), options).body);
  assert.equal(changed.messages.find(m => m.role === 'assistant').reasoning_content, undefined);
});

test('a tool policy change appends the new list after the previous tool result', () => {
  const client = new ModelClient({profile:'qwen4-native', endpoint:'http://127.0.0.1:8080', apiUrl:null});
  const history = new Map();
  const options = {qwen4Native: {verbs, thinkMode:'auto', history, menu:'First native menu'}};
  const first = prompt.slice(0, prompt.indexOf('<think></think>')) + '<think>';
  const req = client.buildRequest(first, options);
  const message = {role:'assistant', content:'', tool_calls:[{type:'function', id:'tool-1',
    function:{name:'read_file', arguments:'{"path":"x"}'}}]};
  history.set(req.qwen4Prefix, {action:'{"a":"read_file","p":"x"}', message, menu:'First native menu'});
  const same = JSON.parse(client.buildRequest(prompt, options).body);
  assert.equal(same.messages.filter(m => m.content === 'First native menu').length, 1);
  const changed = JSON.parse(client.buildRequest(prompt, {qwen4Native:{...options.qwen4Native, verbs:['done'], menu:'Only done'}}).body);
  assert.deepEqual(changed.messages.slice(0,-1), same.messages);
  assert.deepEqual(changed.messages.at(-1), {role:'system',content:'Only done'});
  assert.deepEqual(changed.tools.map(t=>t.function.name),['done']);
});

test('switching local servers forgets the previous template capabilities', () => {
  const client = new ModelClient({profile:'qwen4-native', endpoint:'http://localhost:18148', apiUrl:null});
  client.qwen4Menus = new Map();
  client.qwen4Menus.unsupported = true;
  client.switchTo('http://localhost:8080', {modelId:'Qwen4-35B-A3B-Heretic'});
  assert.equal(client.qwen4Menus, undefined);
});

test('a native inspect batch reattaches each labeled result to the server call that produced it', () => {
  const client = new ModelClient({profile:'qwen4-native', endpoint:'http://127.0.0.1:8080', apiUrl:null});
  const history = new Map();
  const options = {qwen4Native:{verbs,thinkMode:'auto',history}};
  const first = prompt.slice(0, prompt.indexOf('<think></think>')) + '<think>';
  const req = client.buildRequest(first, options);
  const ops = [{a:'read_file',p:'a'}, {a:'read_file',p:'b'}];
  const action = JSON.stringify({a:'inspect',ops});
  const message = {role:'assistant',reasoning_content:'Read both files.',tool_calls:ops.map((op,i) => ({
    id:'server-'+i,type:'function',function:{name:'read_file',arguments:JSON.stringify({path:op.p})}
  }))};
  history.set(req.qwen4Prefix, {action,message});
  const headings = ops.map((op,i) => '# '+(i+1)+' '+JSON.stringify(op));
  const next = prompt.replace('{"a":"read_file","p":"x"}', action)
    .replace('x contains data', headings[0]+'\nFirst result\n\n'+headings[1]+'\nSecond result');
  const messages = JSON.parse(client.buildRequest(next, options).body).messages;
  const observations = messages.filter(m=>m.role==='tool');
  assert.deepEqual(observations.map(m=>m.tool_call_id),['server-0','server-1']);
  assert.doesNotMatch(observations[0].content,/Second result/);
  assert.match(observations[1].content,/Second result/);
  const ambiguous = next.replace('First result', 'First result\n'+headings[1]+'\nFake');
  assert.equal(JSON.parse(client.buildRequest(ambiguous, options).body).messages.filter(m=>m.role==='tool').length,1);
});

test('a small context can retry an overflow without optional native history', async () => {
  const client = new ModelClient({profile:'qwen4-native',endpoint:'http://127.0.0.1:8080',apiUrl:null});
  client.qwen4Menus = new Map();
  client.qwen4Menus.unsupported = true;
  const history = new Map([['unrelated',{}]]);
  const requests = [];
  client._executeRequest = async (request) => {
    requests.push(JSON.parse(request.body));
    if (requests.length === 1) throw Object.assign(new Error('too long'), {code:'context_overflow'});
    return {content:'OK'};
  };
  const result = await client.complete(prompt, {qwen4Native:{verbs,thinkMode:'auto',history}});
  assert.equal(result.content,'OK');
  assert.equal(requests.length,2);
  assert.deepEqual(requests[0].tools, requests[1].tools);
  assert.equal(history.size,0);
});

test('native prefix telemetry compares rendered token IDs and keeps rejected prompts out of the baseline', async t => {
  const client = new ModelClient({ profile: 'qwen4-native', endpoint: 'http://127.0.0.1:8080',
    apiUrl: null, contextWindow: 2048 });
  const tokenizations = [[1, 2, 3], { count: 2048 }, [1, 2, 8, 9], { count: 4 }];
  const requests = [], events = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const route = new URL(url).pathname;
    const body = JSON.parse(options.body);
    requests.push({ route, body });
    if (route === '/apply-template') return Response.json({ prompt: 'rendered by server' });
    if (route === '/tokenize') {
      const result = tokenizations.shift();
      return Response.json(Array.isArray(result) ? { tokens: result } : result);
    }
    const response = reply(['read_file', { path: 'x' }]);
    response.usage = { prompt_tokens: 4, completion_tokens: 1 };
    if (requests.filter(request => request.route === '/v1/chat/completions').length === 2) {
      response.usage.prompt_tokens_details = { cached_tokens: 0 };
    }
    return Response.json(response);
  });
  const options = { nPredict: 128, qwen4Native: { verbs: ['read_file'], thinkMode: 'off',
    prefixState: {}, onPrefix: receipt => events.push(receipt) } };
  await client.complete(prompt, options);
  await assert.rejects(client.complete(prompt, options), { code: 'context_overflow' });
  await client.complete(prompt, options);
  await client.complete(prompt, options);
  assert.deepEqual(events, [
    { inputTokens: 3, previousInputTokens: null, commonPrefixTokens: null, cacheHitTokens: null },
    { inputTokens: 4, previousInputTokens: 3, commonPrefixTokens: 2, cacheHitTokens: 0 },
    { inputTokens: 4, previousInputTokens: 4, commonPrefixTokens: null, cacheHitTokens: null },
  ]);
  const render = requests[0].body;
  assert.equal(render.reasoning_effort, 'none');
  assert.equal(render.tool_choice, 'required');
  assert.equal(render.parallel_tool_calls, false);
  assert.equal(requests.filter(request => request.route === '/v1/chat/completions').length, 3);
});

import { assertionInput } from '../src/assertion-grounding.js';
import { wordsForDirectCommand } from '../src/verification-command.js';
test('standalone assertion translates raw code to exactly one direct shell argument with no expansion', () => {
  const code = "import assert from 'node:assert/strict';\nconst a = \"it's $(echo no) `false` ; && | $x\"; assert.equal(a, a);";
  const data = reply(['check_javascript',{code}]);
  const offered = qwen4Tools(['shell'],false,true);
  assert.deepEqual(offered.map(t=>t.function.name),['check_javascript']);
  assert.deepEqual(qwen4Tools(['done'],false,true),[]);
  const action = parseAction(qwen4ToolAction(data,['shell'],true)).action;
  assert.equal(action.a,'shell');
  assert.deepEqual(wordsForDirectCommand(action.c),['node','--input-type=module','-e',code]);
  assert.equal(assertionInput(action.c,()=>null),code);
  assert.equal(qwen4ToolAction(data,['shell']), '');
  assert.equal(qwen4ToolAction(data,['done'],true), '');
  for (const bad of [reply(['shell',{command:'true'}]),reply(['check_javascript',{code}],['check_javascript',{code}]),
    ...['',' ','x\x00','a'.repeat(16001),null,{}].map(value=>reply(['check_javascript',{code:value}])),
    reply(['check_javascript',{code,other:1}])]) assert.equal(qwen4ToolAction(bad,['shell'],true),'');
});

test('adaptive last resort drops old schemas before fitting a bounded reply, without clipping the input',async t=>{
  const client=new ModelClient({profile:'qwen4-native',endpoint:'http://127.0.0.1:8080',
    contextWindow:8192,nPredict:1300,apiUrl:null});
  t.after(()=>client.close());
  client.qwen4Menus=new Map();
  client.qwen4Menus.unsupported=true;
  const sent=[], counts=[7470,7470,7470,7553,6900,5500,7470];
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    const route=new URL(url).pathname;
    if(route==='/apply-template')return Response.json({prompt:'server text'});
    if(route==='/tokenize')return Response.json({count:counts.shift()});
    assert.equal(route,'/v1/chat/completions');
    sent.push(JSON.parse(opts.body));
    const data=reply(['read_file',{path:'x'}]);
    data.usage={prompt_tokens:7470,completion_tokens:34};
    return Response.json(data);
  });
  const opts={verbs:['read_file'],thinkMode:'off'};
  await assert.rejects(client.complete(prompt,{qwen4Native:opts}),{code:'context_overflow'});
  const history=new Map([['one',{}]]);
  const retry={...opts,fitRemaining:true,history};
  await client.complete(prompt,{qwen4Native:retry});
  assert.equal(history.size,0);
  assert.equal(sent[0].max_tokens,8192-7470-256);
  assert.deepEqual(sent[0].messages,JSON.parse(client.buildRequest(prompt,{qwen4Native:opts}).body).messages);
  assert.equal(client.nPredict,1300);
  await assert.rejects(client.complete(prompt,{qwen4Native:retry}),{code:'context_overflow'});
  history.set('old',{});
  await client.complete(prompt,{qwen4Native:retry});
  assert.equal(sent[1].max_tokens,1300);
  await assert.rejects(client.complete(prompt,{qwen4Native:{...retry,thinkMode:'always'}}),{code:'context_overflow'});
  assert.equal(sent.length,2);
  assert.deepEqual(counts,[]);
});

test('batching advice matches the patch action actually available on this turn', () => {
  const actions = [...verbs, 'patch', 'replace'];
  const rule = set => qwen4ToolMessages(prompt, set)[0].content;
  assert.doesNotMatch(rule(actions), /Batch independent replacements/);
  assert.match(rule([...actions, 'check_python_examples']), /Batch independent replacements/);
  assert.doesNotMatch(rule([...verbs, 'check_python_examples']), /Batch independent replacements/);
  assert.doesNotMatch(rule(verbs), /Batch independent replacements/);
  const edits = [
    { path: 'tax.js', old: '/ 90', new: '/ 100' },
    { path: 'time.js', old: '+ 60', new: '- 60' },
  ];
  const raw = qwen4ToolAction(reply(['patch', { edits }]), actions);
  assert.deepEqual(parseAction(raw, { features: ['patch'] }).action, {
    a: 'patch', edits: edits.map(({ path: p, ...rest }) => ({ p, ...rest })),
  });
});

test('the workspace shell describes legal previews only when direct reading is available', () => {
  const hint = allowed => qwen4Tools(allowed).find(t => t.function.name === 'shell').function.parameters.properties.command.description;
  assert.match(hint(['shell', 'read_file']), /workspace root.*read_file/);
  assert.doesNotMatch(hint(['shell']), /read_file/);
  assert.match(hint(['shell','search']), /search for locations.*exact counts/);
  assert.doesNotMatch(hint(['shell','read_file']), /search for locations/);
});

test('one simple native text preview is a scoped file read, never shell evidence', () => {
  const translate = (command, allowed = verbs) => JSON.parse(qwen4ToolAction(reply(['shell', { command }]), allowed));
  assert.deepEqual(translate('cat lib/item-2.txt'), {a:'read_file', p:'lib/item-2.txt'});
  for (const [command, limit] of [
    ['head log',10], ['head -n 7 log',7], ['head -n30 log',30], ['head -200 log',200],
  ]) assert.deepEqual(translate(command), {a:'read_file', p:'log', start:1, limit});
  assert.deepEqual(translate('cat ./a'), {a:'read_file',p:'./a'});
  assert.deepEqual(translate('head log',['shell']),{a:'shell',c:'head log'});
  assert.equal(qwen4ToolAction(reply(['shell',{command:'cat a'}]),['read_file']), '');
  for (const command of [
    'cat a b','cat /etc/file','cat ../a','cat a/../file','cat .hidden','cat a/.hidden',
    'cat -A a','cat -- a','cat $FILE','cat *','cat log | wc -l','cat log && exit','cat a; echo ok',
    'cat a\npwd', 'cat a\n', 'head -2 file > out','head -n 0 file','head -201 file','head -c5 file',
    'head --bytes=5 file', 'tail -n5 file', 'grep -r x lib', 'cat a\\ b', 'cat <log', 'cat file\0',
  ]) assert.deepEqual(translate(command), {a:'shell', c:command}, command);
  assert.equal(qwen4ToolAction(reply(['shell',{command:'cat a'}],['read_file',{path:'b'}]),verbs),'');
  assert.deepEqual(JSON.parse(qwen4ToolAction(reply(['shell',{command:'cat a', extra:1}]),verbs)),{a:'shell',c:'cat a'});
});

test('compact whole-file reads respect both masks and translate to ordinary inspect', () => {
  const base=['read_file','inspect','read_files'];
  const data = paths => reply(['read_files',{paths}]);
  const available = allowed => qwen4Tools(allowed).find(t=>t.function.name==='read_files');
  const { maxItems }=available(base).function.parameters.properties.paths;
  assert.ok(maxItems>0 && maxItems<=6);
  const paths=Array.from({length:maxItems},(_,i)=>'modules/file '+i+'.js');
  assert.deepEqual(parseAction(qwen4ToolAction(data(paths),base)).action,
    {a:'inspect',ops:paths.map(p=>({a:'read_file',p}))});
  assert.match(qwen4ToolMessages(prompt,base)[0].content,/Use read_files with up to/);
  for (const verb of base) {
    const limited=base.filter(v=>v!==verb);
    assert.equal(available(limited),undefined);
    assert.equal(qwen4ToolAction(data(paths),limited),'');
  }
  for (const bad of [[],['x','x'],[...paths,'too many'],[{}],[null],[''],[' '],['abc\0def'],'x'])
    assert.equal(qwen4ToolAction(data(bad),base),'');
  assert.equal(qwen4ToolAction(reply(['read_files',{paths,other:true}]),base),'');
  assert.equal(qwen4ToolAction(reply(['read_files',{paths}],['read_file',{path:'a'}]),base),'');
});

test('native example checks keep the actual result and elide only the exact script echo', () => {
  const client = new ModelClient({profile:'qwen4-native', endpoint:'http://127.0.0.1:8080', apiUrl:null});
  const history = new Map();
  const options = {qwen4Native:{verbs:[...verbs,'check_python_examples'],thinkMode:'off',history}};
  const first=prompt.slice(0,prompt.indexOf('<think></think>'))+'<think>';
  const action=JSON.stringify({a:'shell',c:'long example checker'});
  const message={role:'assistant',tool_calls:[{id:'receipt',type:'function',function:{name:'check_python_examples',arguments:'{}'}}]};
  history.set(client.buildRequest(first,options).qwen4Prefix,{action,message});
  function content(echo){
    const next=prompt.replace('{"a":"read_file","p":"x"}',action)
      .replace('x contains data','$ '+echo+'\nexit 1\nAssertionError: case failed');
    return JSON.parse(client.buildRequest(next,options).body).messages.find(m=>m.role==='tool').content;
  }
  assert.match(content('long example checker'),/\$ check_python_examples\nexit 1\nAssertionError: case failed/);
  assert.match(content('other command'),/\$ other command/);
  message.tool_calls[0].function.name='shell';
  assert.match(content('long example checker'),/\$ long example checker/);
});

test('successful native Python patch receipts remind the agent only about a still-available checker', async t => {
  const client = new ModelClient({profile:'qwen4-native',endpoint:'http://127.0.0.1:8080',apiUrl:null});
  client.qwen4Menus = new Map();
  client.qwen4Menus.unsupported = true;
  const history = new Map();
  const actions = [...verbs, 'patch', 'replace', 'check_python_examples'];
  const opts = {qwen4Native:{verbs:actions, thinkMode:'off', history, examples:['a.py']}};
  const first=prompt.slice(0,prompt.indexOf('<think></think>'))+'<think>';
  let path = 'next.py';
  t.mock.method(globalThis, 'fetch', async () => {
    const response = reply(['patch',{edits:[{path,old:'return 1',new:'return 2'}]}]);
    response.choices[0].message.tool_calls[0].id='patch-id';
    response.usage={prompt_tokens:4,completion_tokens:8};
    return Response.json(response);
  });
  const result = await client.complete(first,opts);
  assert.equal(history.size,1);
  const receipt = [...history.values()][0];
  assert.equal(receipt.examplesOffered,true);
  const text = 'patched 1 edit across 1 file: next.py';
  function view(input=text, allowed=actions, action=result.content) {
    const next=prompt.replace('{"a":"read_file","p":"x"}',action).replace('x contains data', input);
    return JSON.parse(client.buildRequest(next,{qwen4Native:{...opts.qwen4Native,verbs:allowed}}).body).messages.find(m=>m.role==='tool').content;
  }
  const hint=/\[verification\].*check_python_examples/;
  assert.match(view(),hint);
  assert.match(view(),/patched 1 edit across 1 file: next\.py/);
  assert.doesNotMatch(view('ERROR: overlapping edit'),hint);
  for (const mask of ['check_python_examples', 'shell'])
    assert.doesNotMatch(view(text, actions.filter(v=>v!==mask)),hint);
  assert.doesNotMatch(qwen4ToolMessages(prompt, actions)[0].content,/loop over cases/);
  const cold = await client.complete(first, {qwen4Native:{...opts.qwen4Native, verbs:actions.slice(0,-1)}});
  assert.doesNotMatch(view(text, actions, cold.content),hint);
  path='notes.txt';
  const notes = await client.complete(first,opts);
  assert.doesNotMatch(view('patched 1 edit across 1 file: notes.txt',actions,notes.content),hint);
});

test('an interrupted Python check can use the existing checker without assuming shell state', () => {
  const client = new ModelClient({profile:'qwen4-native', endpoint:'http://127.0.0.1:8080',apiUrl:null});
  const history = new Map();
  const names = [...verbs, 'check_python_examples'];
  const first=prompt.slice(0,prompt.indexOf('<think></think>'))+'<think>';
  function view({command='cd /units && python3 -c "import calc"', offered=true, allowed=names,
                 response='ERROR: shell already runs in workspace: /project. Do not cd to /units; the command did not run.'}={}) {
    const action=JSON.stringify({a:'shell',c:command});
    const message={role:'assistant',tool_calls:[{id:'blocked',type:'function',
      function:{name:'shell',arguments:JSON.stringify({command})}}]};
    const opts={qwen4Native:{verbs:allowed,thinkMode:'off',history}};
    history.set(client.buildRequest(first,opts).qwen4Prefix,{action,message,examplesOffered:offered});
    const next=prompt.replace('{"a":"read_file","p":"x"}',()=>action).replace('x contains data',()=>response);
    const req=JSON.parse(client.buildRequest(next,opts).body);
    assert.equal(req.messages.find(m=>m.role==='assistant').tool_calls[0].id,'blocked');
    const content=req.messages.find(m=>m.role==='tool').content;
    assert.ok(content.includes(response));
    return content;
  }
  const hint=/\[verification\].*check_python_examples.*fresh process/;
  assert.match(view(),hint);
  const command='cd units && python3 -c "assert calc(0) == 0"';
  const obs='$ '+command+'\ncwd: /project\nsandbox: docker:python\nexit ';
  assert.match(view({command,response:obs+'1\n[stderr]\nNameError: name \'calc\' is not defined'}),hint);
  assert.doesNotMatch(view({command,response:obs+'0\nOK'}),hint);
  assert.doesNotMatch(view({command,response:obs+'1\nAssertionError: wrong result'}),hint);
  assert.doesNotMatch(view({command:'cd /units && echo ok'}),hint);
  assert.doesNotMatch(view({command:'echo "python3 -c tests"'}),hint);
  for (const mask of ['check_python_examples','shell'])
    assert.doesNotMatch(view({allowed:names.filter(x=>x!==mask)}),hint);
  assert.doesNotMatch(view({offered:false}),hint);
});

test('a clipped example runner can drop its own echo only when the entire clip can be reproduced', async () => {
  const {clipText} = await import('../src/clip.js');
  const client = new ModelClient({profile:'qwen4-native', endpoint:'http://127.0.0.1:8080',apiUrl:null});
  const history = new Map();
  const options = {qwen4Native:{verbs:[...verbs,'check_python_examples'],thinkMode:'off',history}};
  const first = prompt.slice(0,prompt.indexOf('<think></think>'))+'<think>';
  const id = 'checker-receipt';
  const command='python3 -I -B -c '+ 'x'.repeat(4010)+' unit.py';
  const action=JSON.stringify({a:'shell',c:command});
  const message={role:'assistant',tool_calls:[{id,type:'function',function:{name:'check_python_examples',arguments:'{}'}}]};
  history.set(client.buildRequest(first,options).qwen4Prefix,{action,message});
  function view(body){
    const next=prompt.replace('{"a":"read_file","p":"x"}',()=>action).replace('x contains data',()=>body);
    const response=JSON.parse(client.buildRequest(next,options).body).messages.find(m=>m.role==='tool');
    assert.equal(response.tool_call_id,id);
    return response.content;
  }
  const status='cwd: /project\nsandbox: docker:python\nexit 1\nAssertionError: input must be positive\n';
  const clipped=clipText('$ '+command+'\n'+status);
  assert.match(clipped,/chars clipped/);
  assert.ok(view(clipped).includes('$ check_python_examples\n'+status));
  assert.ok(!view(clipped).includes('chars clipped'));
  const success='cwd: /project\nexit 0\nChecked 4 literal examples in 2 edited modules. Skipped 1 unsupported calls.\n';
  assert.ok(view(clipText('$ '+command+'\n'+success)).includes('$ check_python_examples\n'+success));
  for (const n of [0, 650, 998, 999, 1000, 1001, 4000]) {
    const note = n ? '⚠️ failure\n'.padEnd(n, 'x') : '';
    const raw = clipText('$ ' + command + '\n' + note);
    const expected = n <= 1000 ? '$ check_python_examples\n' + note : raw;
    assert.ok(view(raw).includes(expected), 'retained result size ' + n);
  }
  for(const body of [
    clipped.replace('python3','python2'),clipped.replace('unit.py','none.py'),
    clipped.replace(/(\d+) chars clipped/,(_,n)=>(Number(n)+1)+' chars clipped'),
    clipped.replace('input must be positive','mismatch'),
    clipText('$ '+command+'\n'+status+'unexpected output'.repeat(90)),
    clipText('$ '+command+'\n'+status, 2700),
  ]) assert.ok(view(body).includes(body));
  message.tool_calls[0].function.name='shell';
  assert.ok(view(clipped).includes(clipped));
});

test('a native batch checker can request measured totals without importing untrusted text or relaxing verification', async () => {
  const { pythonExampleCommand } = await import('../src/logic/python-examples.js');
  const { clipText } = await import('../src/clip.js');
  const client = new ModelClient({profile:'qwen4-native',endpoint:'http://127.0.0.1:8080',apiUrl:null});
  const history = new Map();
  const options = {qwen4Native:{verbs:[...verbs,'check_python_examples'],thinkMode:'off',history}};
  const first = prompt.slice(0,prompt.indexOf('<think></think>'))+'<think>';
  const command = pythonExampleCommand(['a.py','b.py']);
  const action = JSON.stringify({a:'shell',c:command});
  const msg = (name) => ({role:'assistant',tool_calls:[{id:'multi-check',type:'function',function:{name,arguments:'{}'}}]});
  const status = 'cwd: /private/source\nsandbox: docker:python\nexit 0\nChecked 5 literal examples in 2 edited modules. Skipped 0 unsupported calls.\nThe parameterized check passed for these examples. Run any other required tests.\n';
  function view(result, {name = 'check_python_examples', examplesOffered = true, exampleReply = 'counts', exampleTask, followUp = false, source = 'read x'} = {}) {
    const frameStart = text => text.replace('Task: read x', () => 'Task: '+source);
    history.set(client.buildRequest(frameStart(first),options).qwen4Prefix,{action,message:msg(name),examplesOffered,exampleReply,exampleTask});
    const frame=followUp?prompt:prompt.replace('<|im_start|>user\nNew user instruction.<|im_end|>\n','');
    const next=frame.replace('{"a":"read_file","p":"x"}',()=>action).replace('x contains data',()=>clipText('$ '+command+'\n'+result));
    const events=JSON.parse(client.buildRequest(frameStart(next),options).body).messages;
    const tool = events.find(m=>m.role==='tool');
    assert.equal(tool.tool_call_id,'multi-check');
    assert.ok(tool.content.includes(result));
    return events.slice(events.indexOf(tool)+1).filter(m=>m.content!=='New user instruction.');
  }
  const [note]=view(status);
  assert.match(note.content,/Unless the user asks for details/);
  assert.match(note.content,/finish all required checks/);
  assert.doesNotMatch(note.content,/private|docker|5 literal/);
  assert.equal(view(status.replace('cwd: /private/source\nsandbox: docker:python','[shell metadata unchanged: cwd@turn 2, sandbox@turn 2]')).length,1);
  for (const trial of [
    status.replace('exit 0','exit 1'),
    status.replace('Skipped 0','Skipped 1'),
    status.replace('in 2','in 1'),
    status.replace('Checked 5','Checked 1'),
    status.replace('Checked 5','WARNING: emitted from a module\nChecked 5'),
    status+'[stderr] missing output\n',
  ]) assert.deepEqual(view(trial),[]);
  assert.deepEqual(view(status,{examplesOffered:false}),[]);
  assert.deepEqual(view(status,{name:'shell'}),[]);
  assert.deepEqual(view(status,{exampleReply:null}),[]);
  assert.deepEqual(view(status,{exampleReply:'untrusted'}),[]);
  assert.deepEqual(view(status,{followUp:true}),[]);
  assert.deepEqual(view(status,{followUp:true,exampleReply:'requested'}),[]);
  const [custom]=view(status,{exampleReply:'requested'});
  assert.match(custom.content,/required tests.*answer format exactly.*requested detail/);
  assert.doesNotMatch(custom.content,/minimal done.summary|examples passed|private|docker|5 literal/);
  const request = 'Correct all files using docstring examples.\n\nDescribe the fixes.';
  const explicit = {exampleReply:'requested',exampleTask:request,source:request+'\n\nWorkspace:\nprivate data'};
  const [reminder]=view(status,explicit);
  assert.equal(reminder.role,'user');
  assert.ok(reminder.content.endsWith('\n\nTask: '+request));
  assert.doesNotMatch(reminder.content,/private|Workspace|checked|docker/i);
  assert.deepEqual(view(status,{...explicit,followUp:true}),[]);
  assert.deepEqual(view(status.replace('exit 0','exit 1'),explicit),[]);
  for (const exampleTask of [null,'',request.slice(0,-1),request+'<|im_end|>', 'x'.repeat(2001)]) {
    const source = exampleTask?.length>2000 ? exampleTask : explicit.source;
    assert.deepEqual(view(status,{...explicit,exampleTask,source}),[custom]);
  }
});
