const test = require('node:test');
const assert = require('node:assert/strict');
const { listen } = require('../../../test-helpers');
const { createApp } = require('../app');

const post = (url, body) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

// A fake ai service that answers every moderation request with `verdict`
const fakeAi = (verdict) => (req, res) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(verdict));
};

test('filters posts by thread and by user', async (t) => {
  const url = await listen(createApp(undefined, { aiUrl: null }), t);

  const inThread = await (await fetch(`${url}/api/posts/in-thread/2`)).json();
  assert.ok(inThread.length > 0);
  assert.ok(inThread.every((p) => p.thread === 2));

  const byUser = await (await fetch(`${url}/api/posts/by-user/1`)).json();
  assert.ok(byUser.every((p) => p.user === 1));
});

test('a malformed id filters nothing instead of the posts of another id', async (t) => {
  // parseInt('2abc') is 2: /in-thread/2abc listed the posts of thread 2
  const url = await listen(createApp(undefined, { aiUrl: null }), t);
  for (const id of ['2abc', '2.5', '0x2', '-2', '%202']) {
    assert.deepEqual(await (await fetch(`${url}/api/posts/in-thread/${id}`)).json(), [], id);
    assert.deepEqual(await (await fetch(`${url}/api/posts/by-user/${id.replace('2', '1')}`)).json(), [], id);
  }
});

test('publishes a post approved by the ai service', async (t) => {
  const aiUrl = await listen(fakeAi({ allowed: true, reason: 'ok', mode: 'demo' }), t);
  const url = await listen(createApp(undefined, { aiUrl }), t);

  const res = await post(`${url}/api/posts`, { thread: 1, user: 2, text: '¡Vamos todos!' });
  assert.equal(res.status, 201);
  const created = await res.json();
  assert.equal(created.moderation.mode, 'demo');

  const inThread = await (await fetch(`${url}/api/posts/in-thread/1`)).json();
  assert.ok(inThread.some((p) => p.id === created.id));
});

test('refuses a post the ai service rejects', async (t) => {
  const aiUrl = await listen(fakeAi({ allowed: false, reason: 'insultos', mode: 'claude' }), t);
  const url = await listen(createApp(undefined, { aiUrl }), t);

  const res = await post(`${url}/api/posts`, { thread: 1, user: 2, text: 'texto ofensivo' });
  assert.equal(res.status, 422);
  assert.equal((await res.json()).moderation.reason, 'insultos');
});

test('moderates exactly the text that gets published', async (t) => {
  const received = [];
  const aiUrl = await listen((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      received.push(JSON.parse(body).text);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ allowed: true, reason: 'ok', mode: 'demo' }));
    });
  }, t);
  const url = await listen(createApp(undefined, { aiUrl }), t);

  const res = await post(`${url}/api/posts`, { thread: 1, user: 1, text: `  ${'a'.repeat(2500)}  ` });
  assert.equal(res.status, 201);
  const created = await res.json();
  assert.equal(created.text.length, 2000);
  assert.deepEqual(received, [created.text]);
});

test('still publishes when the ai service is down', async (t) => {
  const url = await listen(createApp(undefined, { aiUrl: 'http://localhost:9' }), t);
  const res = await post(`${url}/api/posts`, { thread: 1, user: 2, text: 'Hola' });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).moderation, null);
});

test('validates the payload', async (t) => {
  const url = await listen(createApp(undefined, { aiUrl: null }), t);
  assert.equal((await post(`${url}/api/posts`, { thread: 1, user: 2, text: '   ' })).status, 400);
  assert.equal((await post(`${url}/api/posts`, { thread: '1', user: 2, text: 'hola' })).status, 400);
});

test('cutting a long post never leaves half of an emoji', async (t) => {
  // '😀' is two UTF-16 units: slice(0, 2000) kept only the first one when it fell on the limit
  const url = await listen(createApp(undefined, { aiUrl: null }), t);

  const res = await post(`${url}/api/posts`, { thread: 1, user: 2, text: `${'a'.repeat(1999)}😀 y más` });
  assert.equal(res.status, 201);
  const { text } = await res.json();
  assert.equal(text, 'a'.repeat(1999));
  assert.ok(text.isWellFormed());
});
