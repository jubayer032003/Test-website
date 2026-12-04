const { randomUUID } = require('node:crypto');
const { context, ROOT_CONTEXT } = require('@opentelemetry/api');
const { AppError } = require('./telemetry');

const profiles = {
  healthy: {},
  failure: { checkoutException: true },
  mixed: { checkoutException: true },
  latency: { databaseLatency: true },
  recovery: {},
};

let run;
let port;

function configure(actualPort) {
  port = actualPort;
}

async function send(path, options = {}, token) {
  const response = await fetch('http://127.0.0.1:' + port + path, {
    ...options, signal: AbortSignal.timeout(4500),
    headers: { ...options.headers, ...(token ? { 'x-demoshop-traffic': token } : {}) },
  });
  await response.arrayBuffer();
  return response.ok;
}

function checkoutOptions(productId) {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ items: [{ productId, quantity: 1 }] }),
  };
}

function tick(current) {
  if (current !== run || !current.active) return;
  if (Date.now() >= current.deadline) return stop();
  if (current.pending >= 8) return;

  const sequence = current.sent++;
  const failure = current.mode === 'failure' || (current.mode === 'mixed' && sequence % 5 === 2);
  const purchase = failure || (current.mode === 'recovery' && sequence === 0);
  const productId = 1 + (sequence % 6);
  const started = performance.now();
  current.pending++;
  const path = purchase ? '/api/checkout' : sequence % 4 === 1 ? '/api/products/' + productId : '/api/products';
  const options = purchase ? checkoutOptions(productId) : {};
  send(path, options, current.token)
    .then(ok => current[ok ? 'successful' : 'failed']++, () => current.failed++)
    .finally(() => {
      current.pending--;
      current.elapsed += performance.now() - started;
    });
}

function start(mode, rate = 5, seconds = 15) {
  if (run?.active || run?.pending) throw new AppError(409, 'TrafficBusy', 'Stop the current run and wait for its requests to finish.');
  if (!Object.hasOwn(profiles, mode) || !Number.isInteger(rate) || rate < 1 || rate > 20 ||
      !Number.isInteger(seconds) || seconds < 1 || seconds > 30) {
    throw new AppError(400, 'InvalidTraffic', 'Use 1–20 requests per second and a duration of 1–30 seconds.');
  }

  run = {
    active: true, mode, rate, deadline: Date.now() + seconds * 1000, token: randomUUID(),
    sent: 0, successful: 0, failed: 0, pending: 0, elapsed: 0,
  };
  const current = run;
  context.with(ROOT_CONTEXT, () => {
    current.interval = setInterval(() => tick(current), 1000 / rate);
    tick(current);
  });
}

function stop() {
  if (!run) return;
  clearInterval(run.interval);
  run.active = false;
}

function state() {
  if (!run) return { active: false, mode: null, sent: 0, successful: 0, failed: 0, pending: 0, averageMs: null };
  const { active, mode, sent, successful, failed, pending, elapsed } = run;
  return { active, mode, sent, successful, failed, pending, averageMs: (sent - pending) ? Math.round(elapsed / (sent - pending)) : null };
}

function profile(req, fallback) {
  return run && req.headers['x-demoshop-traffic'] === run.token ? profiles[run.mode] : { ...fallback };
}

module.exports = { configure, send, start, stop, state, profile };
