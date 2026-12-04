const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const test = require('node:test');
const { createClient } = require('@libsql/client');

test('Vercel entry point serves the catalog and protects local administration', async () => {
  process.env.VERCEL = '1';
  process.env.NODE_ENV = 'development';
  process.env.PROHORI_ENABLED = 'false';
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;
  const app = require('../src/server');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const health = await fetch(base + '/health').then(response => response.json());
    assert.equal(health.data.status, 'ok');
    assert.equal(health.data.checkoutAvailable, false);
    assert.equal(health.data.faultsAvailable, false);
    assert.match(await fetch(base).then(response => response.text()), /Shop the collection/);
    const products = await fetch(base + '/api/products').then(response => response.json());
    assert.equal(products.data.length, 6);
    assert.deepEqual((await fetch(base + '/api/orders').then(response => response.json())).data, []);
    for (const route of ['/developer', '/developer.html', '/settings', '/settings.html', '/admin.js', '/api/dev/session']) {
      assert.equal((await fetch(base + route)).status, 404, route);
    }
    const checkout = await fetch(base + '/api/checkout', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ items: [{ productId: 1, quantity: 1 }] }),
    });
    assert.equal(checkout.status, 503);
    assert.equal((await checkout.json()).error.code, 'CheckoutUnavailable');
  } finally {
    server.close();
    await once(server, 'close');
    require('../src/database').close();
    await require('../src/instrumentation').sdk.shutdown();
  }
});

test('Hosted SQLite adapter persists orders across connections and isolates browser histories', async () => {
  const hostedStore = require('../src/sqlite-hosted');
  const testRoot = path.resolve(__dirname, '..', 'data');
  fs.mkdirSync(testRoot, { recursive: true });
  const testDirectory = fs.mkdtempSync(path.join(testRoot, 'hosted-sqlite-test-'));
  const file = path.join(testDirectory, 'test.db');
  const url = pathToFileURL(file).href;
  const alice = 'a8f5e9d2-3684-4506-b6f2-045d61a3bc4b';
  const bob = 'e0b42278-65b0-4ef9-9687-191e67ec4ba1';
  const items = [{ productId: 1, quantity: 2 }, { productId: 4, quantity: 1 }];
  let store = hostedStore(createClient({ url }));
  try {
    const product = await store.products(1);
    const order = await store.createOrder(items, alice);
    assert.equal(order.totalCents, 6455);
    assert.equal((await store.products(1)).stock, product.stock - 2);
    assert.equal((await store.orders(undefined, alice)).length, 1);
    assert.deepEqual(await store.orders(undefined, bob), []);
    assert.equal(await store.orders(order.id, bob), undefined);
    await assert.rejects(store.createOrder([{ productId: 1, quantity: 999 }], alice), { name: 'StockUnavailable' });
    assert.equal((await store.products(1)).stock, product.stock - 2);

    store.close();
    store = hostedStore(createClient({ url }));
    const saved = await store.orders(order.id, alice);
    assert.equal(saved.totalCents, 6455);
    assert.equal(saved.items.length, 2);
    assert.equal(Object.hasOwn(saved, 'ownerToken'), false);
  } finally {
    store.close();
    if (path.dirname(testDirectory) === testRoot && path.basename(testDirectory).startsWith('hosted-sqlite-test-')) {
      await fs.promises.rm(testDirectory, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    }
  }
});
