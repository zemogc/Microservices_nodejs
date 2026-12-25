const { PassThrough } = require('stream');

// Server-Sent Events hub. Every write goes through the gateway, so it can tell
// connected browsers about new posts and threads without the services knowing.
// With several gateway instances each one only reaches its own clients; in
// production you would fan out through Redis pub/sub, SNS or similar.
// A browser that stops reading without closing the connection (frozen tab, dead network)
// made every event pile up in memory: past maxBufferBytes unsent, it is disconnected and
// the EventSource reconnects on its own if it comes back.
function createEventHub({ heartbeatMs = 25_000, maxBufferBytes = 1024 * 1024 } = {}) {
  const clients = new Map();

  function send(stream, message) {
    if (stream.destroyed) return;
    stream.write(message);
    if (stream.writableLength > maxBufferBytes) {
      const ctx = clients.get(stream);
      clients.delete(stream);
      stream.destroy();
      if (ctx) ctx.res.destroy();
    }
  }

  function subscribe(ctx) {
    ctx.req.socket.setTimeout(0);
    ctx.req.socket.setNoDelay(true);
    ctx.set({ 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    ctx.type = 'text/event-stream';
    ctx.status = 200;

    const stream = new PassThrough();
    stream.write(`retry: 3000\n\n`);
    const heartbeat = setInterval(() => send(stream, ': ping\n\n'), heartbeatMs);
    clients.set(stream, ctx);

    const close = () => {
      clearInterval(heartbeat);
      clients.delete(stream);
    };
    ctx.req.on('close', close);
    stream.on('close', close);
    ctx.body = stream;
  }

  function publish(event, data) {
    const message = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of [...clients.keys()]) send(client, message);
  }

  return { subscribe, publish, size: () => clients.size };
}

module.exports = { createEventHub };
