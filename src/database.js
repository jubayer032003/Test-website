const { setTimeout: delay } = require('node:timers/promises');
const { span, log, exceptionDetails, AppError } = require('./telemetry');
const localStore = require('./sqlite-local');
const hostedStore = require('./sqlite-hosted');

const hosted = process.env.VERCEL === '1';
const url = process.env.TURSO_DATABASE_URL;
const authToken = process.env.TURSO_AUTH_TOKEN;
const hasHostedDatabase = hosted && /^(libsql|https):\/\//i.test(url || '') && Boolean(authToken);
const checkoutAvailable = !hosted || hasHostedDatabase;
const storage = hasHostedDatabase
  ? hostedStore(require('@libsql/client/web').createClient({ url, authToken }))
  : localStore(hosted);

function observe(table, operation, route, query) {
  const attributes = { 'db.system.name': 'sqlite', 'db.collection.name': table, 'db.operation.name': operation, 'http.route': route };
  return span('database.' + table + '.' + operation.toLowerCase(), attributes, async () => {
    try {
      return await query();
    } catch (error) {
      if (error.code === 'ERR_SQLITE_ERROR' || (hasHostedDatabase && !(error instanceof AppError))) {
        error.telemetryMessage = 'SQLite rejected the ' + operation + ' operation on ' + table;
        log('ERROR', 'database.query.failed', { ...attributes, ...exceptionDetails(error) });
      }
      throw error;
    }
  });
}

function products(id, profile, route) {
  return observe('products', 'SELECT', route, async () => {
    if (profile.databaseLatency) await delay(1800);
    if (profile.databaseFailure) storage.invalidProductQuery();
    return storage.products(id);
  });
}

function quote(items, route) {
  return observe('products', 'SELECT', route, () => storage.quote(items));
}

function createOrder(items, route, ownerToken) {
  return observe('orders', 'INSERT', route, () => storage.createOrder(items, ownerToken));
}

function orders(id, route, ownerToken) {
  return observe('orders', 'SELECT', route, () => storage.orders(id, ownerToken));
}

module.exports = { products, quote, createOrder, orders, ping: storage.ping, close: storage.close, checkoutAvailable };
