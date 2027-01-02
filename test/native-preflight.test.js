import assert from 'node:assert/strict';
import test from 'node:test';
import { ModelClient } from '../src/model.js';

const request = { body: JSON.stringify({ messages:[{role:'user',content:'Read the file.'}], max_tokens:384 }) };
function client(t, endpoint, options = {}) {
  const instance = new ModelClient({
    profile:'qwen4-native', apiUrl:null, contextWindow:8192, timeoutMs:600000, endpoint, ...options,
  });
  t.after(() => instance.close());
  return instance;
}

test('native prompt checks allow local wake time only on loopback and honor shorter limits', async t => {
  const times = [], routes = [];
  t.mock.method(AbortSignal,'timeout', ms => {
    times.push(ms);
    return new AbortController().signal;
  });
  t.mock.method(globalThis,'fetch', async url => {
    const route = new URL(url).pathname;
    routes.push(route);
    if (route === '/apply-template') return Response.json({prompt:'Rendered'});
    assert.equal(route,'/tokenize');
    return Response.json({count:9});
  });
  const c = client(t,'http://127.0.0.1:8080');
  for (const [instance,limit] of [
    [c,30000], [client(t,'http://[::1]:9001'),30000],
    [client(t,'https://localhost:8443',{timeoutMs:1250}),1250],
    [client(t,'http://localhost:8080',{contextPreflightTimeoutMs:400}),400],
    [client(t,'https://localhost.example.org'),5000],
    [client(t,'https://api.example.org',{contextPreflightTimeoutMs:7500}),7500],
  ]) {
    assert.equal(instance.contextPreflightTimeoutMs, limit);
    times.length = 0;
    routes.length = 0;
    const d = await instance._checkQwen4Context(request);
    assert.deepEqual(routes,['/apply-template','/tokenize']);
    assert.equal(d.inputTokens,9);
    assert.deepEqual(times,[limit,limit]);
  }
  // An endpoint can change during an existing session.
  c.endpoint = 'https://primary.example.org';
  times.length = 0;
  await c._checkQwen4Context(request);
  assert.deepEqual(times,[5000,5000]);
  c.contextPreflightTimeoutMs = 8000;
  assert.equal(c.contextPreflightTimeoutMs,8000);
});

test('cancelling native preflight stops the active check without a retry or generation', async t => {
  const c = client(t,'http://localhost:8000');
  const signal = new AbortController();
  const routes = [];
  t.mock.method(globalThis,'fetch',async (url,opts) => {
    routes.push(new URL(url).pathname);
    if (routes.length === 1) return Response.json({prompt:'Rendered'});
    return new Promise((resolve,reject) => {
      opts.signal.addEventListener('abort', () => reject(opts.signal.reason), {once:true});
      signal.abort(new Error('cancelled by test'));
    });
  });
  await assert.rejects(c._checkQwen4Context(request,signal.signal),/cancelled by test/);
  assert.deepEqual(routes,['/apply-template','/tokenize']);
});
