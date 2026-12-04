const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createServer } = require('node:http');
const { once } = require('node:events');
const fs = require('node:fs');
const testWork = require('node:path').resolve(__dirname, '..', 'data');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const test = require('node:test');

async function launch(dataDirectory, environment = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(OTEL_|PROHORI_|DEMO_FAULTS_ENABLED|APP_)/.test(key)));
  const child = spawn(process.execPath, ['src/start.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...env, PORT: '0', NODE_ENV: 'development', DEMOSHOP_DATA_DIR: dataDirectory, PROHORI_ENABLED: 'false', ...environment },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(child, 'exit');
  let output = '';
  let errors = '';
  child.stderr.on('data', chunk => { errors += chunk; });
  const started = new Promise(resolve => child.stdout.on('data', chunk => {
    output += chunk;
    const url = /DemoShop listening at (http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1];
    if (url) resolve(url);
  }));
  const abort = new AbortController();
  let base;
  try {
    base = await Promise.race([
      started,
      exited.then(() => { throw new Error('DemoShop exited during startup. ' + errors); }),
      wait(8000, null, { signal: abort.signal }).then(() => { throw new Error('DemoShop startup timed out. ' + errors); }),
    ]);
  } catch (error) {
    child.kill();
    throw error;
  } finally {
    abort.abort();
  }
  let token;
  async function call(route, expected = 200, method = 'GET', body, extra = {}) {
    const response = await fetch(base + route, {
      method,
      headers: {
        ...(token ? { 'x-demoshop-admin': token } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}), ...extra,
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(7000),
    });
    const raw = await response.text();
    assert.equal(response.status, expected, method + ' ' + route + ': ' + raw);
    return response.headers.get('content-type')?.includes('application/json') ? JSON.parse(raw) : raw;
  }
  return {
    call,
    login: async () => { ({ data: { token } } = await call('/api/dev/session')); },
    get stderr() { return errors; },
    close: async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await exited; },
  };
}

const cart = { items: [{ productId: 1, quantity: 2 }], totalCents: 1 };
const lab = '/api/dev/lab';
const settings = '/api/dev/settings';

function toggle(app, name, enabled = true) {
  return app.call(lab + '/fault', 200, 'PUT', { name, enabled });
}

function tempDirectory(t) {
  fs.mkdirSync(testWork, { recursive: true });
  const directory = fs.mkdtempSync(path.join(testWork, 'demoshop-smoke-'));
  t.after(() => {
    if (path.dirname(directory) === testWork && path.basename(directory).startsWith('demoshop-smoke-')) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  return directory;
}

test('Store, SQLite, faults, traffic and recovery over HTTP', async t => {
  const data = tempDirectory(t);
  let app = await launch(data);
  try {
    assert.match(await app.call('/'), /Everyday essentials/);
    assert.match(await app.call('/app.js'), /localStorage/);
    assert.match(await app.call('/settings'), /type="password"/);
    assert.match(await app.call('/developer'), /Development Fault Laboratory/);
    assert.equal((await app.call('/health')).data.database, 'ok');
    assert.equal((await app.call('/api/products')).data.length, 6);
    assert.equal((await app.call('/api/products/1')).data.stock, 140);
    await app.call('/api/products/0', 400);
    await app.call('/api/products/999', 404);
    await app.call('/api/checkout', 400, 'POST', { items: [{ productId: 1, quantity: 0 }] });
    await app.call('/api/checkout', 409, 'POST', { items: [{ productId: 999, quantity: 1 }] });
    const order = (await app.call('/api/checkout', 201, 'POST', cart)).data;
    assert.equal(order.totalCents, 4980);
    assert.equal((await app.call('/api/products/1')).data.stock, 138);
    assert.equal((await app.call('/api/orders')).data[0].id, order.id);
    assert.equal((await app.call('/api/orders/' + order.id)).data.items[0].quantity, 2);
    await app.call(lab, 403);
    await app.call('/api/dev/session', 403, 'GET', undefined, { origin: 'https://example.invalid' });
    await app.login();
    assert.equal((await app.call(settings)).data.state, 'Not configured');
    await app.call(settings, 400, 'PUT', {
      endpoint: 'invalid-url', apiKey: '', serviceName: 'demoshop', environment: 'test', enabled: true,
    });
    await app.call(settings + '/test', 409, 'POST');
    assert.equal((await app.call(settings + '/generate', 200, 'POST')).data.successful, 3);

    await toggle(app, 'checkoutException');
    await app.call('/api/checkout', 500, 'POST', cart);
    await app.call(lab + '/restore', 200, 'POST');
    await toggle(app, 'databaseLatency');
    const start = performance.now();
    await app.call('/api/products');
    assert.ok(performance.now() - start >= 1700, 'Database path latency was measured');
    await app.call(lab + '/restore', 200, 'POST');
    await toggle(app, 'databaseFailure');
    await app.call('/api/products', 500);
    await app.call('/health');
    await app.call(lab + '/restore', 200, 'POST');

    await toggle(app, 'paymentTimeout');
    await app.call('/api/checkout', 504, 'POST', cart);
    await toggle(app, 'retry');
    const retryStart = performance.now();
    await app.call('/api/checkout', 504, 'POST', cart);
    assert.ok(performance.now() - retryStart >= 1250, 'Three deadlines elapsed');
    await app.call(lab + '/restore', 200, 'POST');

    await toggle(app, 'intermittent');
    for (const expected of [201, 201, 500]) await app.call('/api/checkout', expected, 'POST', cart);
    await app.call(lab + '/restore', 200, 'POST');
    await app.call(lab + '/browser-error', 202, 'POST', { type: 'TypeError' });
    await app.call(lab + '/browser-error', 429, 'POST', { type: 'TypeError' });

    for (const mode of ['healthy', 'failure', 'mixed', 'latency', 'recovery']) {
      await app.call(lab + '/traffic', 202, 'POST', { mode, rate: 10, seconds: 1 });
      await app.call(lab + '/traffic', 409, 'POST', { mode: 'healthy' });
      const deadline = Date.now() + 5000;
      let state;
      do {
        await wait(100);
        state = (await app.call(lab)).data.traffic;
      } while ((state.active || state.pending) && Date.now() < deadline);
      assert.equal(state.active, false);
      assert.ok(state.sent > 0);
      assert.equal(state.sent, state.successful + state.failed);
      if (mode === 'failure' || mode === 'mixed') assert.ok(state.failed > 0);
      if (mode !== 'failure') assert.ok(state.successful > 0);
      if (mode === 'latency') assert.ok(state.averageMs >= 1700);
    }

    await app.call(lab + '/traffic', 202, 'POST', { mode: 'healthy', seconds: 10 });
    assert.equal((await app.call(lab + '/stop', 200, 'POST')).data.traffic.active, false);
    assert.equal((await app.call(lab + '/restore', 200, 'POST')).data.traffic.active, false);
    await app.call('/api/checkout', 201, 'POST', cart);
    await app.close();
    app = await launch(data, { NODE_ENV: 'production' });
    assert.equal((await app.call('/api/orders/' + order.id)).data.totalCents, 4980);
    await app.call('/developer', 404);
    await app.call('/settings', 404);
    await app.call('/api/dev/session', 404);
    await app.call(lab + '/fault', 404, 'PUT', { name: 'checkoutException', enabled: true });
  } finally {
    await app.close();
  }
});

function decodeFields(payload) {
  let index = 0;
  const fields = new Map();
  function varint() {
    let value = 0n;
    let shift = 0n;
    for (;;) {
      assert.ok(index < payload.length && shift <= 63n, 'Valid protobuf varint');
      const byte = payload[index++];
      value |= BigInt(byte & 127) << shift;
      if (!(byte & 128)) return value;
      shift += 7n;
    }
  }
  while (index < payload.length) {
    const tag = Number(varint());
    const field = tag >>> 3;
    const type = tag & 7;
    let value;
    if (type === 0) {
      value = varint();
    } else {
      assert.ok([1, 2, 5].includes(type), 'Supported protobuf wire type');
      const length = type === 2 ? Number(varint()) : type === 1 ? 8 : 4;
      value = payload.subarray(index, index + length);
      index += length;
      assert.ok(index <= payload.length, 'Complete protobuf field');
    }
    if (!fields.has(field)) fields.set(field, []);
    fields.get(field).push(value);
  }
  return fields;
}

function records(payload, ...path) {
  return path.reduce((buffers, field) =>
    buffers.flatMap(buffer => decodeFields(buffer).get(field) || []), [payload]).map(decodeFields);
}

function text(record, field) {
  return record.get(field)?.[0]?.toString() || '';
}

test('Authenticated protobuf exports and correlated telemetry at a local receiver', async t => {
  const data = tempDirectory(t);
  const key = 'demoshop-disposable-test-key';
  const captured = { logs: [], traces: [], metrics: [] };
  let rejectExports = false;
  const receiver = createServer(async (req, res) => {
    const signal = /^\/collector\/v1\/(logs|traces|metrics)$/.exec(req.url)?.[1];
    if (req.method !== 'POST' || !signal || req.headers.authorization !== 'Bearer ' + key ||
        req.headers['content-type'] !== 'application/x-protobuf' || rejectExports) {
      res.writeHead(400).end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    captured[signal].push(Buffer.concat(chunks));
    res.writeHead(200, { 'content-type': 'application/x-protobuf' }).end();
  });
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');

  let app = await launch(data);
  try {
    await app.login();
    const endpoint = 'http://127.0.0.1:' + receiver.address().port + '/collector/v1/traces';
    const saved = await app.call(settings, 200, 'PUT', {
      endpoint, apiKey: key, serviceName: 'demoshop-smoke', environment: 'test', enabled: true,
    });
    assert.equal(saved.data.state, 'Restart required');
    assert.ok(!JSON.stringify(saved).includes(key));
    assert.ok(!JSON.stringify(await app.call(settings)).includes(key));
    assert.ok(fs.readFileSync(path.join(data, 'integration.json'), 'utf8').includes(key));
    await app.call(settings + '/test', 409, 'POST');
    await app.close();
    app = await launch(data);
    await app.login();

    await app.call('/api/products/1');
    await app.call('/api/checkout', 201, 'POST', cart);
    await toggle(app, 'checkoutException');
    await app.call('/api/checkout', 500, 'POST', cart);
    await app.call(lab + '/restore', 200, 'POST');
    await toggle(app, 'databaseFailure');
    await app.call('/api/products', 500);
    await app.call(lab + '/restore', 200, 'POST');
    await toggle(app, 'paymentTimeout');
    await toggle(app, 'retry');
    await app.call('/api/checkout', 504, 'POST', cart);
    await app.call(lab + '/restore', 200, 'POST');
    await app.call(lab + '/browser-error', 202, 'POST', { type: 'TypeError' });
    const result = (await app.call(settings + '/test', 200, 'POST')).data;
    for (const [signal, status] of Object.entries(result.results)) {
      assert.ok(status.accepted > 0 && status.failed === 0, signal + ' export accepted');
      assert.equal(result.signals[signal].state, 'Export accepted');
      assert.ok(Buffer.concat(captured[signal]).includes('demoshop-smoke'));
      assert.ok(!Buffer.concat(captured[signal]).includes(key));
    }

    const spans = captured.traces.flatMap(payload => records(payload, 1, 2, 2));
    for (const name of ['HTTP GET /api/products/:id', 'HTTP POST /api/checkout', 'products.fetch',
      'database.products.select', 'checkout.validate', 'database.orders.insert', 'payment.authorize', 'checkout.complete']) {
      assert.ok(spans.some(record => text(record, 5) === name), name);
    }
    assert.equal(spans.filter(record => text(record, 5) === 'payment.attempt').length, 4);
    assert.ok(spans.filter(record => text(record, 5).startsWith('POST') && record.get(6)?.[0] === 3n).length >= 3,
      'Real outgoing payment CLIENT spans');
    const logs = captured.logs.flatMap(payload => records(payload, 1, 2, 2));
    const failure = logs.find(record => text(record, 12) === 'checkout.failed');
    assert.ok(failure?.get(9)?.[0]?.length === 16 && failure?.get(10)?.[0]?.length === 8);
    assert.ok(spans.some(record => record.get(1)[0].equals(failure.get(9)[0]) && record.get(2)[0].equals(failure.get(10)[0])));
    for (const event of ['database.query.failed', 'payment.timeout', 'retry.attempt', 'browser.exception']) {
      assert.ok(logs.some(record => text(record, 12) === event), event);
    }
    const metrics = captured.metrics.flatMap(payload => records(payload, 1, 2, 2));
    assert.ok(metrics.some(metric => text(metric, 1) === 'demoshop.http.server.requests' && metric.has(7)));
    assert.ok(metrics.some(metric => text(metric, 1) === 'demoshop.http.server.duration' && metric.has(9)));
    assert.ok(metrics.some(metric => text(metric, 1) === 'demoshop.payment.attempts' && metric.has(7)));

    rejectExports = true;
    const failed = (await app.call(settings + '/test', 200, 'POST')).data;
    for (const status of Object.values(failed.signals)) assert.equal(status.state, 'Export failed');
    assert.ok(!app.stderr.includes(key));
    await app.call('/api/products');
    const disconnected = (await app.call(settings + '/disconnect', 200, 'POST')).data;
    assert.equal(disconnected.restartRequired, true);
    assert.equal(disconnected.saved.apiKey, '');
  } finally {
    await app.close();
    receiver.close();
  }
});
