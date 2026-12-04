const http = require('node:http');
const { setTimeout: delay } = require('node:timers/promises');
const { span, log, paymentCalls, AppError } = require('./telemetry');

const timeoutMs = 450;
const dependency = 'demoshop-simulated-payment';
const service = http.createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/authorize') {
    res.writeHead(404).end();
    return;
  }
  if (req.headers['x-demo-dependency-delay'] === '1') {
    await delay(1200);
  }
  if (!res.destroyed) res.writeHead(200, { 'content-type': 'application/json' }).end('{"authorized":true}');
});

let starting;
function start() {
  starting ??= new Promise((resolve, reject) => {
    service.once('error', reject);
    service.listen(0, '127.0.0.1', () => {
      if (process.env.VERCEL === '1') service.unref();
      resolve();
    });
  });
  return starting;
}

function requestAuthorization(slow) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: '127.0.0.1', port: service.address().port, path: '/authorize',
      method: 'POST', headers: { 'x-demo-dependency-delay': slow ? '1' : '0' },
      signal: AbortSignal.timeout(timeoutMs),
    }, response => {
      response.resume();
      response.once('error', reject);
      response.once('end', () => {
        if (response.statusCode === 200) resolve();
        else reject(new AppError(502, 'PaymentRejected', 'Simulated payment authorization failed.'));
      });
    });
    request.once('error', error => {
      reject(error.name === 'AbortError'
        ? new AppError(504, 'PaymentTimeout', 'Simulated payment authorization timed out.')
        : new AppError(502, 'PaymentUnavailable', 'Simulated payment dependency is unavailable.'));
    });
    request.end();
  });
}

function authorize(profile, orderContext) {
  const attributes = {
    ...orderContext, 'server.address': dependency, 'dependency.name': dependency, 'dependency.timeout_ms': timeoutMs,
  };
  return span('payment.authorize', attributes, async operation => {
    await start();
    const maxAttempts = profile.retry ? 3 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const attemptAttributes = { ...attributes, 'retry.attempt': attempt };
      operation.setAttribute('dependency.call_count', attempt);
      if (attempt > 1) log('WARN', 'retry.attempt', attemptAttributes);
      try {
        await span('payment.attempt', attemptAttributes, async attemptSpan => {
          try {
            await requestAuthorization(profile.paymentTimeout);
            attemptSpan.setAttribute('outcome', 'success');
            paymentCalls.add(1, { outcome: 'success', 'dependency.name': dependency });
          } catch (error) {
            attemptSpan.setAttribute('outcome', 'failure');
            paymentCalls.add(1, { outcome: 'failure', 'dependency.name': dependency });
            log('ERROR', error.status === 504 ? 'payment.timeout' : 'payment.failed', {
              ...attemptAttributes, outcome: 'failure', 'exception.type': error.name,
            });
            throw error;
          }
        });
        operation.setAttribute('outcome', 'success');
        return attempt;
      } catch (error) {
        if (attempt === maxAttempts) {
          operation.setAttribute('outcome', 'failure');
          error.dependencyAttempts = attempt;
          throw error;
        }
      }
    }
  });
}

module.exports = { start, stop: () => service.close(), authorize };
