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

app.start().then(server => {
  console.log('DemoShop listening at http://127.0.0.1:' + server.address().port);
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.stop();
    const timeout = setTimeout(() => process.exit(1), 8000);
    timeout.unref();
    server.close(async () => {
      app.closeDatabase();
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
  app.stop();
  app.closeDatabase();
  await sdk.shutdown();
  console.error('DemoShop could not start.', error.code || error.message);
  process.exitCode = 1;
});
