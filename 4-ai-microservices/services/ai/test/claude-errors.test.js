const test = require('node:test');
const assert = require('node:assert/strict');
const { listen } = require('../../../test-helpers');
const users = require('../../users/app');
const threads = require('../../threads/app');
const posts = require('../../posts/app');

const post = (url, body) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

// Fake Messages API on localhost: answers every request with `message` merged into a valid reply
async function fakeMessages(t, message) {
  const calls = [];
  process.env.ANTHROPIC_BASE_URL = await listen(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    calls.push(JSON.parse(body));
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        id: `msg_${calls.length}`,
        type: 'message',
        role: 'assistant',
        model: 'claude-opus-5-5',
        content: [],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 10 },
        ...message,
      })
    );
  }, t);
  process.env.ANTHROPIC_API_KEY = 'test-key';
  t.after(() => {
    delete process.env.ANTHROPIC_BASE_URL;
    delete process.env.ANTHROPIC_API_KEY;
  });
  process.env.USERS_URL = await listen(users.createApp(), t);
  process.env.THREADS_URL = await listen(threads.createApp(), t);
  process.env.POSTS_URL = await listen(posts.createApp(undefined, { aiUrl: null }), t);
  const { createApp } = require('../app');
  return { url: await listen(createApp(), t), calls };
}

const text = (payload) => ({ content: [{ type: 'text', text: JSON.stringify(payload) }] });

test('claude mode: suggests a reply in the voice of the chosen user', async (t) => {
  const { url, calls } = await fakeMessages(t, text({ reply: '¡Yo te ayudo, Marceline!' }));

  const r = await (await post(`${url}/api/ai/suggest-reply`, { threadId: 3, userId: 5 })).json();
  assert.equal(r.mode, 'claude');
  assert.equal(r.reply, '¡Yo te ayudo, Marceline!');

  const prompt = calls[0].messages[0].content;
  // The persona comes from the users service, and the thread posts are attributed by name
  assert.match(prompt, /como si fueras BMO \(@bmo\)/);
  assert.match(prompt, /Título del hilo: Busco una guitarra nueva/);
  assert.match(prompt, /- Marceline Abadeer: /);
  assert.equal(calls[0].output_config.effort, 'medium');
});

test('claude mode: a refusal falls back to the demo engine and says why', async (t) => {
  const { url } = await fakeMessages(t, { stop_reason: 'refusal', stop_details: { category: 'cyber' } });

  const r = await (await post(`${url}/api/ai/moderate`, { text: 'Hola a todos' })).json();
  assert.equal(r.mode, 'demo');
  assert.equal(r.allowed, true);
  assert.equal(r.fallbackReason, 'Claude declined the request (cyber)');
});

test('claude mode: an answer without structured output falls back to the demo engine', async (t) => {
  const { url } = await fakeMessages(t, { stop_reason: 'max_tokens' });

  const r = await (await post(`${url}/api/ai/summarize`, { threadId: 2 })).json();
  assert.equal(r.mode, 'demo');
  assert.equal(r.fallbackReason, 'Claude returned no structured output (stop_reason: max_tokens)');
  assert.equal(r.cached, false);
  // Demo answers are not cached: the next call tries Claude again
  const again = await (await post(`${url}/api/ai/summarize`, { threadId: 2 })).json();
  assert.equal(again.cached, false);
});
