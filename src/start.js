const path = require('node:path');
try {
  process.loadEnvFile(path.join(__dirname, '..', '.env'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
process.env.NODE_ENV ||= 'development';
process.env.OTEL_SEMCONV_STABILITY_OPT_IN ||= 'http';

const { sdk } = require('./instrumentation');
const app = require('./server');
const database = require('./database');
const payment = require('./payment');
const traffic = require('./traffic');

async function start() {
  await payment.start();
  const requested = Number(process.env.PORT || 3001);
  if (!Number.isInteger(requested) || requested < 0 || requested > 65535) throw new Error('Invalid PORT.');
  function listen(target) {
    return new Promise((resolve, reject) => {
      const listening = app.listen(target, '127.0.0.1', error => error ? reject(error) : resolve(listening));
    });
  }
  let server;
  try {
    server = await listen(requested);
  } catch (error) {
    if (requested !== 3001 || error.code !== 'EADDRINUSE') throw error;
    server = await listen(0);
  }
  app.locals.port = server.address().port;
  traffic.configure(app.locals.port);
  return server;
}

function stop() {
  traffic.stop();
  payment.stop();
}

start().then(server => {
  console.log('DemoShop listening at http://127.0.0.1:' + server.address().port);
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    stop();
    const timeout = setTimeout(() => process.exit(1), 8000);
    timeout.unref();
    server.close(async () => {
      database.close();
      try {
        await sdk.shutdown();
      } finally {
        clearTimeout(timeout);
      }
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}).catch(async error => {
  stop();
  database.close();
  await sdk.shutdown();
  console.error('DemoShop could not start.', error.code || error.message);
  process.exitCode = 1;
});
