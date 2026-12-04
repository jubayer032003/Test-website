const { seed, schema, statements, priceLine, orderTotal } = require('./sqlite-catalog');

function hostedStore(client) {
  let ready;

  function initialize() {
    ready ??= client.batch([
      ...schema,
      'CREATE INDEX IF NOT EXISTS orders_by_owner ON orders (ownerToken, id DESC)',
      ...seed.map(args => ({ sql: statements.seed, args })),
    ], 'write').catch(error => {
      ready = undefined;
      throw error;
    });
    return ready;
  }

  async function priceFrom(connection, items) {
    const result = await connection.batch(items.map(item => ({ sql: statements.product, args: [item.productId] })));
    return items.map((item, index) => priceLine(result[index].rows[0], item));
  }

  return {
    async products(id) {
      await initialize();
      if (id === undefined) return (await client.execute(statements.products)).rows;
      return (await client.execute({ sql: statements.product, args: [id] })).rows[0];
    },
    async quote(items) {
      await initialize();
      const productResults = await client.batch(
        items.map(item => ({ sql: statements.product, args: [item.productId] })), 'read',
      );
      return items.map((item, index) => priceLine(productResults[index].rows[0], item));
    },
    async createOrder(items, ownerToken) {
      await initialize();
      const write = await client.transaction('write');
      try {
        const priced = await priceFrom(write, items);
        const totalCents = orderTotal(priced);
        const createdAt = new Date().toISOString();
        const order = await write.execute({
          sql: 'INSERT INTO orders (createdAt, totalCents, ownerToken) VALUES (?, ?, ?)',
          args: [createdAt, totalCents, ownerToken],
        });
        const id = Number(order.lastInsertRowid);
        await write.batch(priced.flatMap(({ productId, quantity, name, unitPriceCents }) => [
          { sql: statements.reduceStock, args: [quantity, productId, quantity] },
          { sql: statements.insertItem, args: [id, productId, name, quantity, unitPriceCents] },
        ]));
        await write.commit();
        return { id, createdAt, totalCents, items: priced };
      } finally {
        write.close();
      }
    },
    async orders(id, ownerToken) {
      if (!ownerToken) return id === undefined ? [] : undefined;
      await initialize();
      if (id === undefined) {
        const result = await client.execute({
          sql: statements.orders + ' WHERE ownerToken = ? ORDER BY id DESC LIMIT 25',
          args: [ownerToken],
        });
        return result.rows;
      }
      const result = await client.execute({
        sql: statements.orders + ' WHERE id = ? AND ownerToken = ?',
        args: [id, ownerToken],
      });
      const order = result.rows[0];
      if (!order) return undefined;
      const items = await client.execute({ sql: statements.items, args: [id] });
      return { ...order, items: items.rows };
    },
    async ping() {
      await initialize();
      return client.execute('SELECT 1');
    },
    close() { client.close(); },
  };
}

module.exports = hostedStore;
