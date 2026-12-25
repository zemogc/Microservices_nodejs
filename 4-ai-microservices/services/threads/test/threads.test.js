const test = require('node:test');
const assert = require('node:assert/strict');
const { listen } = require('../../../test-helpers');
const { createApp } = require('../app');

const post = (url, body) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('lists threads newest first', async (t) => {
  const url = await listen(createApp(), t);
  const threads = await (await fetch(`${url}/api/threads`)).json();
  const dates = threads.map((th) => th.createdAt);
  assert.deepEqual(dates, [...dates].sort().reverse());
});

test('creates a thread and serves it by id', async (t) => {
  const url = await listen(createApp(), t);

  const res = await post(`${url}/api/threads`, { title: '  Nueva aventura  ', createdBy: 2, tag: 'eventos' });
  assert.equal(res.status, 201);
  const created = await res.json();
  assert.equal(created.title, 'Nueva aventura');

  const fetched = await (await fetch(`${url}/api/threads/${created.id}`)).json();
  assert.deepEqual(fetched, created);
});

test('an id with trailing characters is not read as another thread', async (t) => {
  const url = await listen(createApp(), t);
  assert.equal((await fetch(`${url}/api/threads/1`)).status, 200);
  for (const id of ['1abc', '1.5']) {
    assert.equal((await fetch(`${url}/api/threads/${id}`)).status, 404, id);
  }
});

test('rejects invalid threads', async (t) => {
  const url = await listen(createApp(), t);
  assert.equal((await post(`${url}/api/threads`, { title: '', createdBy: 1 })).status, 400);
  assert.equal((await post(`${url}/api/threads`, { title: 'Hola', createdBy: 'finn' })).status, 400);
});

test('a missing, null or blank tag becomes "general"', async (t) => {
  const url = await listen(createApp(), t);
  for (const tag of [undefined, null, '', '   ']) {
    const created = await (await post(`${url}/api/threads`, { title: 'Sin etiqueta', createdBy: 1, tag })).json();
    assert.equal(created.tag, 'general', `tag ${JSON.stringify(tag)}`);
  }
  const tagged = await (await post(`${url}/api/threads`, { title: 'Con etiqueta', createdBy: 1, tag: '  eventos ' })).json();
  assert.equal(tagged.tag, 'eventos');
});

test('cutting a long title or tag never leaves half of an emoji', async (t) => {
  // slice(0, 120) kept only the first UTF-16 unit of an emoji sitting on the limit
  const url = await listen(createApp(), t);

  const res = await post(`${url}/api/threads`, { title: `${'t'.repeat(119)}🎸 extra`, createdBy: 1, tag: `${'e'.repeat(23)}🎵` });
  assert.equal(res.status, 201);
  const thread = await res.json();
  assert.equal(thread.title, 't'.repeat(119));
  assert.equal(thread.tag, 'e'.repeat(23));
});
