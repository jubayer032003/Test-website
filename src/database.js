const { DatabaseSync } = require('node:sqlite');
const { mkdirSync } = require('node:fs');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { dataDirectory } = require('./integration-config');
const { span, log, exceptionDetails, AppError } = require('./telemetry');

const seed = [
  [1, 'Trail Bottle', 2490, 'A stainless steel bottle with a leakproof cap.', 140],
  [2, 'Field Notebook', 850, 'A pocket notebook with dotted, recycled paper.', 180],
  [3, 'Everyday Tote', 1890, 'A durable canvas tote with an inside pocket.', 120],
  [4, 'Camp Mug', 1475, 'An enamel mug with a rolled stainless steel rim.', 130],
  [5, 'Desk Organizer', 3290, 'A beechwood tray for everyday essentials.', 90],
  [6, 'Cable Kit', 1250, 'Six reusable ties and a zippered cable pouch.', 160],
];

mkdirSync(dataDirectory, { recursive: true });
const db = new DatabaseSync(join(dataDirectory, 'demoshop.db'));
db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 2500;');
db.exec([
  'CREATE TABLE IF NOT EXISTS products (id INTEGER PRIMARY KEY, name TEXT NOT NULL, priceCents INTEGER NOT NULL CHECK(priceCents >= 0), description TEXT NOT NULL, stock INTEGER NOT NULL CHECK(stock >= 0))',
  'CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY, createdAt TEXT NOT NULL, totalCents INTEGER NOT NULL CHECK(totalCents >= 0))',
  'CREATE TABLE IF NOT EXISTS order_items (orderId INTEGER NOT NULL REFERENCES orders(id), productId INTEGER NOT NULL REFERENCES products(id), name TEXT NOT NULL, quantity INTEGER NOT NULL CHECK(quantity > 0), unitPriceCents INTEGER NOT NULL, PRIMARY KEY (orderId, productId))',
].join(';'));

function transaction(operation) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

transaction(() => {
  const insert = db.prepare('INSERT OR IGNORE INTO products (id, name, priceCents, description, stock) VALUES (?, ?, ?, ?, ?)');
  for (const product of seed) insert.run(...product);
});

const selectProduct = db.prepare('SELECT * FROM products WHERE id = ?');
const selectProducts = db.prepare('SELECT * FROM products ORDER BY id');
const selectOrders = db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 25');
const selectOrder = db.prepare('SELECT * FROM orders WHERE id = ?');
const selectItems = db.prepare('SELECT productId, name, quantity, unitPriceCents FROM order_items WHERE orderId = ? ORDER BY productId');
const insertOrder = db.prepare('INSERT INTO orders (createdAt, totalCents) VALUES (?, ?)');
const insertItem = db.prepare('INSERT INTO order_items (orderId, productId, name, quantity, unitPriceCents) VALUES (?, ?, ?, ?, ?)');
const reduceStock = db.prepare('UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?');

function observe(table, operation, route, query) {
  const attributes = { 'db.system.name': 'sqlite', 'db.collection.name': table, 'db.operation.name': operation, 'http.route': route };
  return span('database.' + table + '.' + operation.toLowerCase(), attributes, async () => {
    try {
      return await query();
    } catch (error) {
      if (error.code === 'ERR_SQLITE_ERROR') {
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
    if (profile.databaseFailure) db.prepare('SELECT nonexistent_demo_column FROM products').all();
    return id === undefined ? selectProducts.all() : selectProduct.get(id);
  });
}

function priceItems(items) {
  return items.map(({ productId, quantity }) => {
    const product = selectProduct.get(productId);
    if (!product || product.stock < quantity) {
      throw new AppError(409, 'StockUnavailable', 'An item is unavailable in the requested quantity.');
    }
    return { productId, quantity, name: product.name, unitPriceCents: product.priceCents };
  });
}

function quote(items, route) {
  return observe('products', 'SELECT', route, () => priceItems(items));
}

function createOrder(items, route) {
  return observe('orders', 'INSERT', route, () => transaction(() => {
    const priced = priceItems(items);
    const totalCents = priced.reduce((total, item) => total + item.unitPriceCents * item.quantity, 0);
    const createdAt = new Date().toISOString();
    const id = Number(insertOrder.run(createdAt, totalCents).lastInsertRowid);
    for (const item of priced) {
      reduceStock.run(item.quantity, item.productId, item.quantity);
      insertItem.run(id, item.productId, item.name, item.quantity, item.unitPriceCents);
    }
    return { id, createdAt, totalCents, items: priced };
  }));
}

function orders(id, route) {
  return observe('orders', 'SELECT', route, () => {
    if (id === undefined) return selectOrders.all();
    const order = selectOrder.get(id);
    return order && { ...order, items: selectItems.all(id) };
  });
}

module.exports = { products, quote, createOrder, orders, ping: () => db.prepare('SELECT 1').get(), close: () => db.close() };
