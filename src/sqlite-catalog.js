const { AppError } = require('./telemetry');

const seed = [
  [1, 'Trail Bottle', 2490, 'A stainless steel bottle with a leakproof cap.', 140],
  [2, 'Field Notebook', 850, 'A pocket notebook with dotted, recycled paper.', 180],
  [3, 'Everyday Tote', 1890, 'A durable canvas tote with an inside pocket.', 120],
  [4, 'Camp Mug', 1475, 'An enamel mug with a rolled stainless steel rim.', 130],
  [5, 'Desk Organizer', 3290, 'A beechwood tray for everyday essentials.', 90],
  [6, 'Cable Kit', 1250, 'Six reusable ties and a zippered cable pouch.', 160],
];

const statements = {
  seed: 'INSERT OR IGNORE INTO products (id, name, priceCents, description, stock) VALUES (?, ?, ?, ?, ?)',
  product: 'SELECT * FROM products WHERE id = ?',
  products: 'SELECT * FROM products ORDER BY id',
  orders: 'SELECT id, createdAt, totalCents FROM orders',
  items: 'SELECT productId, name, quantity, unitPriceCents FROM order_items WHERE orderId = ? ORDER BY productId',
  insertItem: 'INSERT INTO order_items (orderId, productId, name, quantity, unitPriceCents) VALUES (?, ?, ?, ?, ?)',
  reduceStock: 'UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?',
};

const schema = [
  'CREATE TABLE IF NOT EXISTS products (id INTEGER PRIMARY KEY, name TEXT NOT NULL, priceCents INTEGER NOT NULL CHECK(priceCents >= 0), description TEXT NOT NULL, stock INTEGER NOT NULL CHECK(stock >= 0))',
  'CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY, createdAt TEXT NOT NULL, totalCents INTEGER NOT NULL CHECK(totalCents >= 0), ownerToken TEXT)',
  'CREATE TABLE IF NOT EXISTS order_items (orderId INTEGER NOT NULL REFERENCES orders(id), productId INTEGER NOT NULL REFERENCES products(id), name TEXT NOT NULL, quantity INTEGER NOT NULL CHECK(quantity > 0), unitPriceCents INTEGER NOT NULL, PRIMARY KEY (orderId, productId))',
];

function priceLine(product, { productId, quantity }) {
  if (!product || product.stock < quantity) {
    throw new AppError(409, 'StockUnavailable', 'An item is unavailable in the requested quantity.');
  }
  return { productId, quantity, name: product.name, unitPriceCents: product.priceCents };
}

function orderTotal(items) {
  return items.reduce((total, item) => total + item.unitPriceCents * item.quantity, 0);
}

module.exports = { seed, schema, statements, priceLine, orderTotal };
