const { log, AppError } = require('./telemetry');

const available = process.env.NODE_ENV === 'development' && process.env.DEMO_FAULTS_ENABLED !== 'false';
const flags = Object.seal({
  checkoutException: false,
  databaseLatency: false,
  databaseFailure: false,
  paymentTimeout: false,
  intermittent: false,
  retry: false,
});
const intermittentEvery = 3;
let eligible = 0;

function setFault(name, enabled) {
  if (!available || !Object.hasOwn(flags, name) || typeof enabled !== 'boolean') {
    throw new AppError(400, 'InvalidFault', 'Select a valid development fault.');
  }
  if (flags[name] === enabled) return;
  flags[name] = enabled;
  if (name === 'intermittent') eligible = 0;
  log(enabled ? 'WARN' : 'INFO', enabled ? 'fault.activated' : 'fault.cleared', { 'fault.name': name });
}

function restore() {
  for (const name of Object.keys(flags)) {
    if (flags[name]) setFault(name, false);
  }
}

function checkoutFault(profile) {
  if (profile.checkoutException) {
    const error = new TypeError('Controlled checkout calculation received a missing discount.');
    error.telemetryMessage = error.message;
    throw error;
  }
  if (profile.intermittent && ++eligible % intermittentEvery === 0) {
    throw new AppError(500, 'IntermittentCheckoutError', 'Checkout failed. Try again.');
  }
}

module.exports = { available, flags, setFault, restore, checkoutFault, intermittentEvery };
