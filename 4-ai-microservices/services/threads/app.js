const Koa = require('koa');
const Router = require('@koa/router');
const { bodyParser } = require('@koa/bodyparser');
const seed = require('./db.json');
const { observability } = require('./observability');

// slice() counts UTF-16 units: an emoji on the limit would keep only its first half
// (a lone surrogate, shown as «�»), so a split pair is dropped whole
const cut = (text, max) => {
  const head = text.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(head) ? head.slice(0, -1) : head;
};

function createApp(data = structuredClone(seed)) {
  const app = new Koa();
  const router = new Router();
  let nextId = Math.max(0, ...data.threads.map((t) => t.id)) + 1;

  const obs = observability('threads');
  app.use(obs.middleware);
  app.use(bodyParser({ jsonLimit: '100kb' }));

  router.get('/api/threads', (ctx) => {
    ctx.body = [...data.threads].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  });

  router.get('/api/threads/:threadId', (ctx) => {
    // parseInt('1abc') is 1: only plain digits name a thread
    const id = /^\d+$/.test(ctx.params.threadId) ? Number(ctx.params.threadId) : NaN;
    const thread = data.threads.find((t) => t.id === id);
    if (!thread) ctx.throw(404, 'Thread not found');
    ctx.body = thread;
  });

  router.post('/api/threads', (ctx) => {
    const { title, createdBy, tag } = ctx.request.body || {};
    // A missing, null or blank tag falls back to 'general' instead of being stored as "null" or "".
    const label = tag == null ? '' : String(tag).trim();
    if (typeof title !== 'string' || !title.trim()) ctx.throw(400, 'title is required');
    if (!Number.isInteger(createdBy)) ctx.throw(400, 'createdBy must be a user id');

    const thread = {
      id: nextId++,
      title: cut(title.trim(), 120),
      createdBy,
      tag: cut(label || 'general', 24),
      createdAt: new Date().toISOString(),
    };
    data.threads.push(thread);
    ctx.status = 201;
    ctx.body = thread;
  });

  router.get('/health', (ctx) => {
    ctx.body = { service: 'threads', status: 'ok', uptime: process.uptime(), ...obs.stats, count: data.threads.length };
  });

  app.use(router.routes());
  app.use(router.allowedMethods());
  return app;
}

module.exports = { createApp };
