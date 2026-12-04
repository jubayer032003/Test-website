require('./instrumentation');
const express = require('express');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { context, trace, SpanStatusCode } = require('@opentelemetry/api');
const database = require('./database');
const checkout = require('./checkout');
const faults = require('./faults');
const traffic = require('./traffic');
const { activeConfig, status, configurationError, flushTest } = require('./instrumentation');
const { readConfiguration, publicConfiguration, saveConfiguration, disconnect } = require('./integration-config');
const { log, exceptionDetails, recordError, requestMetrics, span, AppError } = require('./telemetry');

const app = express();
const web = path.join(__dirname, '..', 'public');
const adminViews = path.join(__dirname, '..', 'views');
const hosted = process.env.VERCEL === '1';
const dev = !hosted && process.env.NODE_ENV === 'development';
const adminToken = randomUUID();
let lastBrowserReport = 0;
app.disable('x-powered-by');
app.enable('case sensitive routing');
app.enable('strict routing');

function ok(res, data, statusCode = 200) {
  return res.status(statusCode).json({ data });
}

app.use((req, res, next) => {
  const port = req.app.locals.port;
  if (!hosted && (req.socket.remoteAddress !== '127.0.0.1' ||
      !['127.0.0.1:' + port, 'localhost:' + port].includes(req.headers.host?.toLowerCase()))) {
    return next(new AppError(403, 'LocalOnly', 'Use the local DemoShop address.'));
  }
  res.set({
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  next();
});

function localAdmin(req, res, next) {
  if (!dev) return next(new AppError(404, 'NotFound', 'Page not found.'));
  const origin = req.headers.origin;
  const site = req.headers['sec-fetch-site'];
  if ((origin && origin !== 'http://' + req.headers.host) || (site && !['same-origin', 'none'].includes(site))) {
    return next(new AppError(403, 'AdminOrigin', 'Open the controls from the local DemoShop page.'));
  }
  res.set('Cache-Control', 'no-store');
  next();
}

function requireAdmin(req, res, next) {
  if (req.headers['x-demoshop-admin'] !== adminToken) {
    return next(new AppError(403, 'AdminRequired', 'A local administrator session is required.'));
  }
  next();
}

function requireFaults(req, res, next) {
  if (!faults.available) return next(new AppError(404, 'NotFound', 'Fault controls are disabled.'));
  next();
}

app.get('/', (req, res) => res.sendFile(path.join(web, 'index.html')));
app.get('/developer', localAdmin, requireFaults, (req, res) => res.sendFile(path.join(adminViews, 'developer.html')));
app.get('/settings', localAdmin, (req, res) => res.sendFile(path.join(adminViews, 'settings.html')));
for (const asset of ['admin.js', 'developer.js', 'settings.js']) {
  app.get('/' + asset, localAdmin, (req, res) => res.sendFile(path.join(adminViews, asset)));
}
app.use(express.static(web, { index: false, redirect: false }));

app.use(requestMetrics);
app.use(express.json({ limit: '16kb' }));
app.use((req, res, next) => {
  req.faultProfile = hosted ? {} : traffic.profile(req, faults.flags);
  next();
});

function idFrom(value) {
  const id = Number(value);
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(id)) {
    throw new AppError(400, 'InvalidId', 'Use a positive integer ID.');
  }
  return id;
}

app.get('/health', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  await database.ping();
  ok(res, {
    status: 'ok', database: 'ok', checkoutAvailable: database.checkoutAvailable,
    settingsAvailable: dev, faultsAvailable: dev && faults.available,
    faultsActive: dev && Object.values(faults.flags).some(Boolean),
  });
});

app.get('/api/products{/:id}', async (req, res) => {
  const id = req.params.id === undefined ? undefined : idFrom(req.params.id);
  const attributes = { 'http.route': req.telemetryRoute };
  const products = await span('products.fetch', attributes, async () => {
    const result = await database.products(id, req.faultProfile, req.telemetryRoute);
    if (!result) throw new AppError(404, 'ProductNotFound', 'Product not found.');
    log('INFO', 'products.loaded', { ...attributes, 'http.response.status_code': 200, 'products.count': Array.isArray(result) ? result.length : 1 });
    return result;
  });
  ok(res, products);
});

const orderCookie = 'demoshop_order_scope';
function orderOwner(req) {
  if (!hosted) return undefined;
  return req.headers.cookie?.match(/(?:^|;\s*)demoshop_order_scope=([0-9a-f-]{36})(?:;|$)/)?.[1];
}

app.post('/api/checkout', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!database.checkoutAvailable) {
    throw new AppError(503, 'CheckoutUnavailable', 'Checkout is unavailable until the store database is connected.');
  }
  const owner = orderOwner(req);
  req.orderOwner = hosted ? owner || randomUUID() : undefined;
  const order = await checkout(req);
  if (hosted && !owner) {
    res.cookie(orderCookie, req.orderOwner, {
      httpOnly: true, sameSite: 'lax', secure: true, maxAge: 180 * 24 * 60 * 60 * 1000,
    });
  }
  ok(res, order, 201);
});

app.get('/api/orders{/:id}', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const id = req.params.id === undefined ? undefined : idFrom(req.params.id);
  const result = await database.orders(id, req.telemetryRoute, orderOwner(req));
  if (!result) throw new AppError(404, 'OrderNotFound', 'Order not found.');
  ok(res, result);
});

app.use('/api/dev', localAdmin);
app.get('/api/dev/session', (req, res) => ok(res, { token: adminToken, faultsAvailable: faults.available }));
app.use('/api/dev', requireAdmin);

function configurationState() {
  const saved = readConfiguration();
  const changed = JSON.stringify(saved) !== JSON.stringify(activeConfig);
  const configured = activeConfig.enabled && !configurationError;
  return {
    saved: publicConfiguration(saved),
    active: publicConfiguration(activeConfig),
    restartRequired: changed,
    state: changed ? 'Restart required' : configured ? 'Configured' : configurationError ? 'Export failed' : 'Not configured',
    signals: status,
  };
}

app.get('/api/dev/settings', (req, res) => ok(res, configurationState()));
app.put('/api/dev/settings', (req, res) => {
  try {
    saveConfiguration(req.body || {});
  } catch (error) {
    if (error.code && error.code !== 'ERR_INVALID_URL') throw error;
    const message = error.code === 'ERR_INVALID_URL' ? 'Enter a valid telemetry URL.' : error.message;
    throw new AppError(400, 'InvalidSettings', message);
  }
  log('INFO', 'integration.settings.saved');
  ok(res, configurationState());
});
app.post('/api/dev/settings/disconnect', (req, res) => {
  disconnect();
  log('INFO', 'integration.settings.disconnected');
  ok(res, configurationState());
});

async function generateTelemetry() {
  const outcomes = await Promise.all(['/api/products', '/api/products/1', '/api/orders'].map(route => traffic.send(route)));
  return { sent: outcomes.length, successful: outcomes.filter(Boolean).length };
}

app.post('/api/dev/settings/generate', async (req, res) => ok(res, await generateTelemetry()));
app.post('/api/dev/settings/test', async (req, res) => {
  const current = configurationState();
  if (current.restartRequired) throw new AppError(409, 'RestartRequired', 'Restart DemoShop to activate the saved configuration.');
  if (current.state !== 'Configured') throw new AppError(409, 'ExportUnavailable', 'Enable a valid OTLP configuration and restart DemoShop.');
  const results = await flushTest(async () => {
    await generateTelemetry();
    await span('integration.test', {}, () => log('INFO', 'integration.test.export'));
  });
  if (!results) throw new AppError(409, 'TestBusy', 'A connection test is already running.');
  ok(res, { results, ...configurationState() });
});

const lab = express.Router();
app.use('/api/dev/lab', requireFaults, lab);
function labState() {
  return { faults: faults.flags, intermittentEvery: faults.intermittentEvery, traffic: traffic.state() };
}
lab.get('/', (req, res) => ok(res, labState()));
lab.put('/fault', (req, res) => {
  faults.setFault(req.body?.name, req.body?.enabled);
  ok(res, labState());
});
lab.post('/traffic', (req, res) => {
  if (req.body?.mode === 'recovery' && Object.values(faults.flags).some(Boolean)) {
    throw new AppError(409, 'FaultsActive', 'Restore healthy operation before generating recovery traffic.');
  }
  traffic.start(req.body?.mode, req.body?.rate, req.body?.seconds);
  ok(res, labState(), 202);
});
lab.post('/stop', (req, res) => {
  traffic.stop();
  ok(res, labState());
});
lab.post('/restore', (req, res) => {
  traffic.stop();
  faults.restore();
  ok(res, labState());
});
lab.post('/browser-error', async (req, res) => {
  const now = Date.now();
  if (now - lastBrowserReport < 1000) throw new AppError(429, 'ReportRateLimited', 'Wait a moment before triggering another browser error.');
  const type = req.body?.type;
  if (!['Error', 'TypeError', 'ReferenceError', 'RangeError', 'SyntaxError', 'UnhandledRejection'].includes(type)) {
    throw new AppError(400, 'InvalidBrowserError', 'Unrecognized browser exception type.');
  }
  lastBrowserReport = now;
  const attributes = { 'error.origin': 'browser', 'exception.type': type, 'http.route': '/developer' };
  await span('browser.exception.report', attributes, activeSpan => {
    activeSpan.setStatus({ code: SpanStatusCode.ERROR });
    activeSpan.addEvent('browser.exception', attributes);
    log('ERROR', 'browser.exception', attributes);
  });
  ok(res, { reported: true }, 202);
});

app.use((req, res, next) => next(new AppError(404, 'NotFound', 'Page not found.')));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  const httpStatus = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 500;
  const details = exceptionDetails(error);
  const activeContext = context.active();
  const root = req.requestSpan || trace.getSpan(activeContext);
  if (httpStatus >= 500 && root) recordError(root, error);
  const route = req.telemetryRoute;
  if (route || httpStatus >= 500) {
    log(httpStatus >= 500 ? 'ERROR' : 'WARN', route === '/api/checkout' ? 'checkout.failed' : 'request.failed', {
      ...req.checkoutContext, ...details, 'http.route': route || '/unmatched',
      'http.response.status_code': httpStatus, outcome: 'failure',
      ...(error.dependencyAttempts || req.dependencyAttempts ? { 'dependency.call_count': error.dependencyAttempts || req.dependencyAttempts } : {}),
    }, root ? trace.setSpan(activeContext, root) : activeContext);
  }
  const known = error instanceof AppError;
  res.status(httpStatus).json({
    error: {
      code: known ? error.name : httpStatus === 400 ? 'InvalidRequest' : 'RequestFailed',
      message: known ? error.message : httpStatus === 400 ? 'The request body is invalid.' : 'The request could not be completed.',
    },
  });
});

module.exports = app;
