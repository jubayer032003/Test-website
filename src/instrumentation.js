process.env.OTEL_SEMCONV_STABILITY_OPT_IN ||= 'http';

const { NodeSDK } = require('@opentelemetry/sdk-node');
const { resourceFromAttributes } = require('@opentelemetry/resources');
const { BatchSpanProcessor, AlwaysOnSampler } = require('@opentelemetry/sdk-trace-base');
const { BatchLogRecordProcessor } = require('@opentelemetry/sdk-logs');
const { PeriodicExportingMetricReader } = require('@opentelemetry/sdk-metrics');
const { HttpInstrumentation } = require('@opentelemetry/instrumentation-http');
const { ExpressInstrumentation } = require('@opentelemetry/instrumentation-express');
const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-proto');
const { OTLPMetricExporter } = require('@opentelemetry/exporter-metrics-otlp-proto');
const { OTLPLogExporter } = require('@opentelemetry/exporter-logs-otlp-proto');
const { readConfiguration, exporterOptions, signals } = require('./integration-config');

const activeConfig = readConfiguration();
const version = process.env.APP_VERSION || '1.0.0';
const resource = resourceFromAttributes({
  'service.name': activeConfig.serviceName,
  'service.version': version,
  'deployment.environment.name': activeConfig.environment,
});

const status = {};
let options;
let configurationError = false;
if (activeConfig.enabled) {
  try {
    options = exporterOptions(activeConfig);
  } catch {
    configurationError = true;
    console.error('Invalid OTLP configuration. Review Integration Settings.');
  }
}

function track(signal, Exporter) {
  const exporter = options && new Exporter(options[signal]);
  const current = status[signal] = {
    state: exporter ? 'Configured' : 'Not configured',
    attempts: 0, accepted: 0, failed: 0, timestamp: null,
  };
  return {
    export(payload, callback) {
      if (!exporter) return callback({ code: 0 });
      current.attempts++;
      current.state = 'Export attempted';
      current.timestamp = new Date().toISOString();
      const complete = result => {
        const accepted = result.code === 0;
        current[accepted ? 'accepted' : 'failed']++;
        current.state = accepted ? 'Export accepted' : 'Export failed';
        current.timestamp = new Date().toISOString();
        callback(result);
      };
      try {
        exporter.export(payload, complete);
      } catch {
        complete({ code: 1 });
      }
    },
    forceFlush: () => exporter?.forceFlush() ?? Promise.resolve(),
    shutdown: () => exporter?.shutdown() ?? Promise.resolve(),
  };
}

const spanProcessor = new BatchSpanProcessor(track('traces', OTLPTraceExporter), {
  scheduledDelayMillis: 1000, exportTimeoutMillis: 3500, maxQueueSize: 1024, maxExportBatchSize: 256,
});
const logProcessor = new BatchLogRecordProcessor({
  exporter: track('logs', OTLPLogExporter), scheduledDelayMillis: 1000, exportTimeoutMillis: 3500,
  maxQueueSize: 1024, maxExportBatchSize: 256,
});
const metricReader = new PeriodicExportingMetricReader({
  exporter: track('metrics', OTLPMetricExporter),
  exportIntervalMillis: Math.max(3500, Math.min(60000, Number(process.env.OTEL_METRIC_EXPORT_INTERVAL) || 5000)),
  exportTimeoutMillis: 3500,
});

function applyHttpAttributes(span, req, res) {
  if (req.telemetryRoute) {
    span.setAttribute('http.route', req.telemetryRoute);
    span.updateName('HTTP ' + req.method + ' ' + req.telemetryRoute);
    if (res.statusCode) span.setAttribute('http.response.status_code', res.statusCode);
  }
  const attributes = span.attributes;
  for (const key of ['http.url', 'http.target', 'url.full']) {
    const value = attributes?.[key];
    if (typeof value === 'string' && value.includes('?')) span.setAttribute(key, value.split('?')[0]);
  }
  if (attributes?.['url.query']) span.setAttribute('url.query', '[redacted]');
}

const sdk = new NodeSDK({
  resource,
  autoDetectResources: false,
  sampler: new AlwaysOnSampler(),
  spanProcessors: [spanProcessor],
  logRecordProcessors: [logProcessor],
  metricReaders: [metricReader],
  instrumentations: [
    new HttpInstrumentation({
      requestHook: (span, req) => {
        if ('httpVersion' in req) req.requestSpan = span;
      },
      applyCustomAttributesOnSpan: applyHttpAttributes,
      ignoreIncomingRequestHook: req => /^\/(?:api\/dev(?:\/|$)|health(?:[/?]|$))/.test(req.url),
    }),
    new ExpressInstrumentation(),
  ],
});
sdk.start();

let testing = false;
async function flushTest(makeTraffic) {
  if (testing) return null;
  testing = true;
  try {
    const before = Object.fromEntries(signals.map(signal => [signal, { ...status[signal] }]));
    await makeTraffic();
    await Promise.allSettled([spanProcessor.forceFlush(), logProcessor.forceFlush(), metricReader.forceFlush()]);
    return Object.fromEntries(signals.map(signal => [signal, {
      accepted: status[signal].accepted - before[signal].accepted,
      failed: status[signal].failed - before[signal].failed,
    }]));
  } finally {
    testing = false;
  }
}

module.exports = { sdk, activeConfig, status, configurationError, flushTest };
