import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { switchToModel } from '../src/model-launcher.js';
import { detectEndpoint } from '../src/model.js';

test('selecting a sleeping llama.cpp model wakes and attaches instead of launching another server', async t => {
  let sleeping = true;
  let completions = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/health' || req.url === '/props') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(req.url === '/props' ? { is_sleeping: sleeping, total_slots: 1 } : { status: 'ok' }));
      return;
    }
    if (req.url === '/completion' && req.method === 'POST') {
      completions++;
      sleeping = false;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"content":" ready"}');
      return;
    }
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"data":[{"id":"local.gguf"}]}');
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  let selected = null;
  const messages = [];
  const ok = await switchToModel({ switchTo: value => { selected = value; } },
    { name: 'local', label: 'Local model', endpoint, script: '/must-not-run', match: '' },
    { out: text => messages.push(text), stop: async () => { throw Error('must not stop'); } });
  assert.equal(ok, true);
  assert.equal(selected, endpoint);
  assert.equal(completions, 1);
  assert.match(messages.join(''), /Waking the sleeping model/);
});

test('startup prefers a resident model over a sleeping gateway without generating on either', async t => {
  const sleeping = 'http://127.0.0.1:19001', other = 'http://127.0.0.1:19002';
  const originalList = process.env.BANTAM_ENDPOINTS;
  const originalEndpoint = process.env.BANTAM_ENDPOINT;
  process.env.BANTAM_ENDPOINTS = [sleeping, other].join(',');
  delete process.env.BANTAM_ENDPOINT;
  t.after(() => {
    if (originalList === undefined) delete process.env.BANTAM_ENDPOINTS;
    else process.env.BANTAM_ENDPOINTS = originalList;
    if (originalEndpoint !== undefined) process.env.BANTAM_ENDPOINT = originalEndpoint;
  });
  let state = 'awake';
  const calls = [];
  t.mock.method(globalThis, 'fetch', async address => {
    calls.push(address);
    const url = new URL(address);
    if (url.pathname === '/health') return Response.json({status:'ok'});
    assert.equal(url.pathname, '/props');
    if (url.origin === other && state === 'legacy') return new Response('', {status:404});
    return Response.json({is_sleeping:url.origin === sleeping || state === 'asleep'});
  });
  assert.equal(await detectEndpoint(), other);
  state = 'legacy';
  assert.equal(await detectEndpoint(), other);
  state = 'asleep';
  assert.equal(await detectEndpoint(), sleeping);
  calls.length = 0;
  assert.equal(await detectEndpoint({endpoint:sleeping}), sleeping);
  assert.deepEqual(calls, []);
});
