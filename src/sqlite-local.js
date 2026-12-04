const { DatabaseSync } = require('node:sqlite');
const { mkdirSync } = require('node:fs');
const { join } = require('node:path');
const { dataDirectory } = require('./integration-config');
const { seed, schema, statements, priceLine, orderTotal } = require('./sqlite-catalog');

function localStore(inMemory) {
  if (!inMemory) mkdirSync(dataDirectory, { recursive: true });
  const db = new DatabaseSync(inMemory ? ':memory:' : join(dataDirectory, 'demoshop.db'));
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 2500;');
  db.exec(schema.join(';'));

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
    const insert = db.prepare(statements.seed);
    for (const product of seed) insert.run(...product);
  });

  const selectProduct = db.prepare(statements.product);
  const selectProducts = db.prepare(statements.products);
  const selectOrders = db.prepare(statements.orders + ' ORDER BY id DESC LIMIT 25');
  const selectOrder = db.prepare(statements.orders + ' WHERE id = ?');
  const selectItems = db.prepare(statements.items);
  const insertOrder = db.prepare('INSERT INTO orders (createdAt, totalCents) VALUES (?, ?)');
  const insertItem = db.prepare(statements.insertItem);
  const reduceStock = db.prepare(statements.reduceStock);

  function quote(items) {
    return items.map(item => priceLine(selectProduct.get(item.productId), item));
  }

  return {
    products(id) { return id === undefined ? selectProducts.all() : selectProduct.get(id); },
    invalidProductQuery() { db.prepare('SELECT nonexistent_demo_column FROM products').all(); },
    quote,
    createOrder(items) {
      return transaction(() => {
        const priced = quote(items);
        const totalCents = orderTotal(priced);
        const createdAt = new Date().toISOString();
        const id = Number(insertOrder.run(createdAt, totalCents).lastInsertRowid);
        for (const item of priced) {
          reduceStock.run(item.quantity, item.productId, item.quantity);
          insertItem.run(id, item.productId, item.name, item.quantity, item.unitPriceCents);
        }
        return { id, createdAt, totalCents, items: priced };
      });
    },
    orders(id) {
      if (id === undefined) return selectOrders.all();
      const order = selectOrder.get(id);
      return order && { ...order, items: selectItems.all(id) };
    },
    ping() { return db.prepare('SELECT 1').get(); },
    close() { db.close(); },
  };
}

module.exports = localStore;
