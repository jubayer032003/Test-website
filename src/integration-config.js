const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const dataDirectory = path.resolve(process.env.DEMOSHOP_DATA_DIR || path.join(__dirname, '..', 'data'));
const settingsFile = path.join(dataDirectory, 'integration.json');
const signals = ['traces', 'metrics', 'logs'];
const env = process.env;

function validateEndpoint(value) {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new Error('Use an HTTP or HTTPS endpoint without embedded credentials or a fragment.');
  }
  if (url.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('Remote telemetry endpoints must use HTTPS.');
  }
  return url;
}

function signalUrl(endpoint, signal) {
  const url = validateEndpoint(endpoint);
  const base = url.pathname.replace(/\/+$/, '').replace(/\/v1\/(traces|metrics|logs)$/, '');
  url.pathname = `${base}/v1/${signal}`;
  return url.href;
}

function readConfiguration() {
  try {
    if (env.VERCEL !== '1') return JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    return environmentConfiguration();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return environmentConfiguration();
  }
}

function environmentConfiguration() {
  return {
    enabled: env.PROHORI_ENABLED === 'true',
    endpoint: env.PROHORI_OTLP_ENDPOINT || env.OTEL_EXPORTER_OTLP_ENDPOINT || '',
    apiKey: env.PROHORI_API_KEY || '',
    serviceName: env.OTEL_SERVICE_NAME || env.SERVICE_NAME || 'demoshop-web',
    environment: env.APP_ENVIRONMENT || env.NODE_ENV || 'development',
  };
}

function exporterOptions(config) {
  const headers = {};
  for (const entry of (env.OTEL_EXPORTER_OTLP_HEADERS || '').split(',')) {
    const separator = entry.indexOf('=');
    if (separator < 1) continue;
    const name = entry.slice(0, separator).trim().toLowerCase();
    headers[name] = decodeURIComponent(entry.slice(separator + 1).trim());
  }
  if (config.apiKey) headers.authorization = `Bearer ${config.apiKey}`;
  return Object.fromEntries(signals.map(signal => {
    const override = env[`OTEL_EXPORTER_OTLP_${signal.toUpperCase()}_ENDPOINT`];
    if (!override && !config.endpoint) throw new Error('Provide a base endpoint or all three signal endpoints.');
    const url = override ? validateEndpoint(override).href : signalUrl(config.endpoint, signal);
    return [signal, { url, headers, timeoutMillis: 2500, concurrencyLimit: 2 }];
  }));
}

function saveConfiguration(input) {
  const previous = readConfiguration();
  const { endpoint, apiKey, serviceName, environment, enabled } = input;
  if (typeof enabled !== 'boolean' || [endpoint, apiKey, serviceName, environment].some(value => typeof value !== 'string')) {
    throw new Error('Supply an endpoint, API key field, service name, environment and enable setting.');
  }
  const config = {
    enabled,
    endpoint: endpoint.trim() || previous.endpoint,
    apiKey: apiKey.trim() || previous.apiKey,
    serviceName: serviceName.trim(),
    environment: environment.trim(),
  };
  if (!/^[\w.-]{1,80}$/.test(config.serviceName) || !/^[\w.-]{1,80}$/.test(config.environment)) {
    throw new Error('Use 1–80 letters, digits, underscores, periods or hyphens for service and environment.');
  }
  if (config.endpoint.length > 2048 || config.apiKey.length > 2048 || /[^\x21-\x7e]/.test(config.apiKey)) {
    throw new Error('The endpoint or API key has an invalid format.');
  }
  if (config.endpoint) validateEndpoint(config.endpoint);
  if (enabled) exporterOptions(config);
  writeConfiguration(config);
}

function writeConfiguration(config) {
  fs.mkdirSync(dataDirectory, { recursive: true });
  const temporary = `${settingsFile}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(config, null, 2), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, settingsFile);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function disconnect() {
  writeConfiguration({ ...readConfiguration(), enabled: false, apiKey: '' });
}

function publicConfiguration(config) {
  const { apiKey, endpoint, ...visible } = config;
  let maskedEndpoint = '';
  if (endpoint) {
    try {
      const url = validateEndpoint(endpoint);
      maskedEndpoint = `${url.origin}${url.pathname}${url.search ? '?[masked]' : ''}`;
    } catch {
      maskedEndpoint = '[invalid endpoint]';
    }
  }
  return { ...visible, endpoint: maskedEndpoint, apiKey: apiKey ? '••••••••' : '' };
}

module.exports = { dataDirectory, signals, readConfiguration, saveConfiguration, disconnect, publicConfiguration, exporterOptions };
