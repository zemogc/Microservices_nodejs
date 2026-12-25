const test = require('node:test');
const assert = require('node:assert/strict');
const { listen } = require('../../../test-helpers');
const { createApp } = require('../app');

// A gateway with an AI budget of `limit` calls per minute in front of a stub AI service
async function gateway(t, { limit, trustProxy = false }) {
  process.env.AI_RATE_LIMIT = String(limit);
  if (trustProxy) process.env.TRUST_PROXY = 'true';
  t.after(() => {
    delete process.env.AI_RATE_LIMIT;
    delete process.env.TRUST_PROXY;
  });
  process.env.AI_URL = await listen((req, res) => res.end('{}'), t);
  const url = await listen(createApp(), t);
  return (forwardedFor) =>
    fetch(`${url}/api/ai/ask`, {
      method: 'POST',
      body: '{}',
      headers: forwardedFor ? { 'x-forwarded-for': forwardedFor } : {},
    });
}

test('without TRUST_PROXY a forged X-Forwarded-For does not buy a new AI budget', async (t) => {
  const call = await gateway(t, { limit: 1 });
  assert.equal((await call('10.0.0.1')).status, 200);
  assert.equal((await call('10.0.0.2')).status, 429);
  assert.equal((await call('10.0.0.3')).status, 429);
});

test('behind a trusted proxy each client address has its own AI budget', async (t) => {
  const call = await gateway(t, { limit: 1, trustProxy: true });
  assert.equal((await call('10.0.0.1')).status, 200);
  assert.equal((await call('10.0.0.1')).status, 429);
  const other = await call('10.0.0.2');
  assert.equal(other.status, 200);
  assert.equal(other.headers.get('ratelimit-remaining'), '0');
});

test('the AI budget comes back once the minute is over', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const call = await gateway(t, { limit: 2 });
  assert.equal((await call()).headers.get('ratelimit-remaining'), '1');
  assert.equal((await call()).status, 200);

  t.mock.timers.tick(59_000);
  const limited = await call();
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '1');

  t.mock.timers.tick(1_000);
  const fresh = await call();
  assert.equal(fresh.status, 200);
  assert.equal(fresh.headers.get('ratelimit-remaining'), '1');
});

test('behind the ALB a client cannot forge the address it is limited by', async (t) => {
  // The ALB appends the address it saw to whatever X-Forwarded-For the client sent, so only the
  // last entry is trustworthy: taking the first one let every request claim a fresh budget
  const call = await gateway(t, { limit: 1, trustProxy: true });
  assert.equal((await call('1.1.1.1, 10.0.0.1')).status, 200);
  assert.equal((await call('2.2.2.2, 10.0.0.1')).status, 429);
  assert.equal((await call('10.0.0.1')).status, 429);
});
