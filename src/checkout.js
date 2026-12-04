const { randomUUID } = require('node:crypto');
const database = require('./database');
const payment = require('./payment');
const { checkoutFault } = require('./faults');
const { span, log, AppError } = require('./telemetry');

function validate(body) {
  const items = body?.items;
  if (!Array.isArray(items) || items.length < 1 || items.length > 50) {
    throw new AppError(400, 'InvalidCart', 'Supply between 1 and 50 cart items.');
  }
  const quantities = new Map();
  for (const item of items) {
    const { productId, quantity } = item || {};
    if (!Number.isSafeInteger(productId) || productId < 1 || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      throw new AppError(400, 'InvalidCart', 'Use valid product IDs and quantities from 1 to 99.');
    }
    const combined = (quantities.get(productId) || 0) + quantity;
    if (combined > 99) throw new AppError(400, 'InvalidCart', 'A product quantity cannot exceed 99.');
    quantities.set(productId, combined);
  }
  return Array.from(quantities, ([productId, quantity]) => ({ productId, quantity }));
}

function checkout(req) {
  const attributes = { 'http.route': '/api/checkout', 'checkout.request_id': randomUUID() };
  req.checkoutContext = attributes;
  return span('checkout', attributes, async operation => {
    log('INFO', 'checkout.started', attributes);
    const items = await span('checkout.validate', attributes, async () => {
      const items = validate(req.body);
      await database.quote(items, attributes['http.route']);
      checkoutFault(req.faultProfile);
      return items;
    });
    const attempts = await payment.authorize(req.faultProfile, attributes);
    operation.setAttribute('dependency.call_count', attempts);
    req.dependencyAttempts = attempts;
    return span('checkout.complete', attributes, async () => {
      const order = await database.createOrder(items, attributes['http.route'], req.orderOwner);
      log('INFO', 'checkout.completed', {
        ...attributes, 'http.response.status_code': 201, 'dependency.call_count': attempts, outcome: 'success',
      });
      return order;
    });
  });
}

module.exports = checkout;
