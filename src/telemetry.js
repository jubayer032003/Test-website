const { context, trace, metrics, SpanStatusCode } = require('@opentelemetry/api');
const { logs, SeverityNumber } = require('@opentelemetry/api-logs');
const { activeConfig } = require('./instrumentation');
const tracer = trace.getTracer('demoshop');
const meter = metrics.getMeter('demoshop');
const logger = logs.getLogger('demoshop');

const requests = meter.createCounter('demoshop.http.server.requests', { unit: '{request}' });
const duration = meter.createHistogram('demoshop.http.server.duration', {
  unit: 's',
  advice: { explicitBucketBoundaries: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 5] },
});
const paymentCalls = meter.createCounter('demoshop.payment.attempts', { unit: '{attempt}' });
const routes = [
  ['GET', /^\/api\/products$/, '/api/products'],
  ['GET', /^\/api\/products\/[^/]+$/, '/api/products/:id'],
  ['POST', /^\/api\/checkout$/, '/api/checkout'],
  ['GET', /^\/api\/orders$/, '/api/orders'],
  ['GET', /^\/api\/orders\/[^/]+$/, '/api/orders/:id'],
];

function log(level, event, attributes = {}, activeContext = context.active()) {
  logger.emit({
    context: activeContext,
    timestamp: Date.now(),
    severityNumber: SeverityNumber[level],
    severityText: level,
    eventName: event,
    body: event.replaceAll('.', ' '),
    attributes: { 'event.name': event, 'service.name': activeConfig.serviceName, ...attributes },
  });
}

function exceptionDetails(error) {
  const frames = String(error.stack || '').replaceAll('\\', '/').split('\n').slice(1)
    .filter(frame => /\/src\/[\w.-]+\.js:\d+:\d+/.test(frame))
    .slice(0, 6).map(frame => frame.replace(/(?:[A-Za-z]:)?\/[^(\n]*\/src\//, 'src/').trim());
  return {
    'exception.type': error.name || 'Error',
    'exception.message': error.telemetryMessage || 'Application operation failed',
    'exception.stacktrace': frames.join('\n'),
    ...(error.code === 'ERR_SQLITE_ERROR' ? { 'db.response.status_code': String(error.errcode || error.code) } : {}),
  };
}

function recordError(activeSpan, error) {
  const details = exceptionDetails(error);
  activeSpan.setStatus({ code: SpanStatusCode.ERROR, message: details['exception.message'] });
  activeSpan.setAttribute('error.type', details['exception.type']);
  activeSpan.addEvent('exception', details);
  return details;
}

function span(name, attributes, operation) {
  return tracer.startActiveSpan(name, { attributes }, async activeSpan => {
    try {
      return await operation(activeSpan);
    } catch (error) {
      if (!error.status || error.status >= 500) recordError(activeSpan, error);
      throw error;
    } finally {
      activeSpan.end();
    }
  });
}

function requestMetrics(req, res, next) {
  const route = routes.find(([method, pattern]) => req.method === method && pattern.test(req.path))?.[2];
  if (!route) return next();
  const activeContext = context.active();
  const start = performance.now();
  const recordedSpan = trace.getSpan(activeContext);
  const rootSpan = req.requestSpan || recordedSpan;
  req.telemetryRoute = route;
  rootSpan?.setAttribute('http.route', route);
  rootSpan?.updateName('HTTP ' + req.method + ' ' + route);
  res.once('finish', () => {
    const status = res.statusCode;
    const attrs = {
      'http.route': route, 'http.request.method': req.method,
      'http.response.status_code': status, outcome: status < 400 ? 'success' : 'failure',
    };
    rootSpan?.setAttributes(attrs);
    requests.add(1, attrs, activeContext);
    duration.record((performance.now() - start) / 1000, attrs, activeContext);
  });
  res.once('close', () => {
    if (res.writableFinished) return;
    const attrs = { 'http.route': route, 'http.request.method': req.method, 'error.type': 'client_abort', outcome: 'failure' };
    requests.add(1, attrs, activeContext);
    duration.record((performance.now() - start) / 1000, attrs, activeContext);
  });
  next();
}

class AppError extends Error {
  constructor(status, code, message, telemetryMessage = message) {
    super(message);
    this.name = code;
    this.status = status;
    this.telemetryMessage = telemetryMessage;
  }
}

module.exports = { log, exceptionDetails, recordError, span, requestMetrics, paymentCalls, AppError };
