const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { createEventHub } = require('../events');

// Contexto mínimo de Koa para suscribir un navegador sin abrir un socket real
function fakeCtx() {
  const req = new EventEmitter();
  req.socket = { setTimeout() {}, setNoDelay() {} };
  const res = { destroyed: false, destroy() { this.destroyed = true; } };
  return { req, res, set() {}, type: null, status: null, body: null };
}

test('a browser that stops reading is dropped instead of buffering events forever', (t) => {
  const hub = createEventHub({ heartbeatMs: 60_000, maxBufferBytes: 64 * 1024 });
  const stalled = fakeCtx();
  hub.subscribe(stalled);
  t.after(() => stalled.body.destroy());
  assert.equal(hub.size(), 1);

  // Nadie lee el stream (pestaña congelada o red caída sin cerrar la conexión)
  const item = { text: 'x'.repeat(2000) };
  for (let i = 0; i < 200; i++) hub.publish('post', { item });

  assert.equal(hub.size(), 0);
  assert.equal(stalled.res.destroyed, true);
  assert.ok(stalled.body.writableLength <= 64 * 1024 + 4096, `buffered ${stalled.body.writableLength} bytes`);
});

test('a browser that keeps reading stays subscribed', async (t) => {
  const hub = createEventHub({ heartbeatMs: 60_000, maxBufferBytes: 64 * 1024 });
  const live = fakeCtx();
  hub.subscribe(live);
  t.after(() => live.body.destroy());
  live.body.resume();

  for (let i = 0; i < 200; i++) {
    hub.publish('post', { item: { text: 'x'.repeat(2000) } });
    await new Promise(setImmediate);
  }

  assert.equal(hub.size(), 1);
  assert.equal(live.res.destroyed, false);
});
