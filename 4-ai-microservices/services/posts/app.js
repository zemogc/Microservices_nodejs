const Koa = require('koa');
const Router = require('@koa/router');
const { bodyParser } = require('@koa/bodyparser');
const seed = require('./db.json');
const { observability } = require('./observability');

// Asks the ai service whether a post can be published. If the ai service
// is down or slow we publish anyway: moderation must never take posts down.
async function moderate(text, aiUrl, headers) {
  if (!aiUrl) return null;
  try {
    const res = await fetch(`${aiUrl}/api/ai/moderate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(Number(process.env.MODERATION_TIMEOUT_MS) || 15000),
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

// parseInt('2abc') is 2: only plain digits name a thread or a user
const toId = (raw) => (/^\d+$/.test(raw) ? Number(raw) : NaN);

// slice() counts UTF-16 units: an emoji on the limit lost its second half and the post
// was stored with a lone surrogate (shown as «�»), so a split pair is dropped whole
const cut = (text, max) => {
  const head = text.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(head) ? head.slice(0, -1) : head;
};

function createApp(data = structuredClone(seed), { aiUrl = process.env.AI_URL } = {}) {
  const app = new Koa();
  const router = new Router();
  let nextId = Math.max(0, ...data.posts.map((p) => p.id)) + 1;

  const obs = observability('posts');
  app.use(obs.middleware);
  app.use(bodyParser({ jsonLimit: '100kb' }));

  router.get('/api/posts', (ctx) => {
    ctx.body = data.posts;
  });

  router.get('/api/posts/in-thread/:threadId', (ctx) => {
    const id = toId(ctx.params.threadId);
    ctx.body = data.posts.filter((post) => post.thread === id);
  });

  router.get('/api/posts/by-user/:userId', (ctx) => {
    const id = toId(ctx.params.userId);
    ctx.body = data.posts.filter((post) => post.user === id);
  });

  router.post('/api/posts', async (ctx) => {
    const { thread, user, text } = ctx.request.body || {};
    if (!Number.isInteger(thread)) ctx.throw(400, 'thread must be a thread id');
    if (!Number.isInteger(user)) ctx.throw(400, 'user must be a user id');
    if (typeof text !== 'string' || !text.trim()) ctx.throw(400, 'text is required');

    // Moderate exactly what gets published: the full body (up to 100 kB) could get a post
    // rejected for text that, cut to 2000 characters, would never have been stored.
    const clean = cut(text.trim(), 2000);
    const verdict = await moderate(clean, aiUrl, obs.forward(ctx));
    if (verdict && verdict.allowed === false) {
      ctx.status = 422;
      ctx.body = { error: 'Post rejected by moderation', moderation: verdict };
      return;
    }

    const post = {
      id: nextId++,
      thread,
      user,
      text: clean,
      createdAt: new Date().toISOString(),
      moderation: verdict ? { mode: verdict.mode, reason: verdict.reason } : null,
    };
    data.posts.push(post);
    ctx.status = 201;
    ctx.body = post;
  });

  router.get('/health', (ctx) => {
    ctx.body = { service: 'posts', status: 'ok', uptime: process.uptime(), ...obs.stats, count: data.posts.length };
  });

  app.use(router.routes());
  app.use(router.allowedMethods());
  return app;
}

module.exports = { createApp };
