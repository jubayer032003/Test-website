function renderStatus(state) {
  byId('connection-state').textContent = state.state;
  const rows = Object.entries(state.signals).map(([signal, result]) => {
    const item = document.createElement('li');
    item.textContent = signal[0].toUpperCase() + signal.slice(1) + ' · ' + result.state +
      (result.timestamp ? ' · ' + new Date(result.timestamp).toLocaleTimeString() : '');
    return item;
  });
  byId('signal-status').replaceChildren(...rows);
}

function renderConfiguration(state) {
  renderStatus(state);
  byId('endpoint').value = state.saved.endpoint.includes('?[masked]') ? '' : state.saved.endpoint;
  byId('endpoint').placeholder = state.saved.endpoint || 'https://…';
  byId('api-key').value = '';
  byId('api-key').placeholder = state.saved.apiKey ? 'Saved key on server' : 'Enter the ingestion key';
  byId('service-name').value = state.saved.serviceName;
  byId('environment').value = state.saved.environment;
  byId('enabled').checked = state.saved.enabled;
  message('configuration-message', state.restartRequired
    ? 'Configuration saved — restart required. Press Ctrl+C in the DemoShop terminal, then run npm start.'
    : '');
}

async function perform(button, statusId, operation) {
  const controls = [...document.querySelectorAll('button')];
  controls.forEach(control => { control.disabled = true; });
  try {
    await operation();
  } catch (error) {
    message(statusId, error.message, true);
  } finally {
    controls.forEach(control => { control.disabled = false; });
    button.focus();
  }
}

byId('settings').addEventListener('submit', event => {
  event.preventDefault();
  perform(event.submitter, 'configuration-message', async () => {
    const state = await admin('/settings', 'PUT', {
      endpoint: byId('endpoint').value, apiKey: byId('api-key').value,
      serviceName: byId('service-name').value, environment: byId('environment').value, enabled: byId('enabled').checked,
    });
    renderConfiguration(state);
    if (!state.restartRequired) message('configuration-message', 'Configuration saved.');
  });
});

byId('disconnect').addEventListener('click', event => perform(event.currentTarget, 'configuration-message', async () => {
  const state = await admin('/settings/disconnect', 'POST');
  renderConfiguration(state);
  if (!state.restartRequired) message('configuration-message', 'Integration disabled.');
}));

byId('generate').addEventListener('click', event => perform(event.currentTarget, 'test-status', async () => {
  const result = await admin('/settings/generate', 'POST');
  message('test-status', result.successful + ' of ' + result.sent + ' test requests succeeded.');
}));

byId('test').addEventListener('click', event => perform(event.currentTarget, 'test-status', async () => {
  message('test-status', 'Sending OTLP test exports…');
  const state = await admin('/settings/test', 'POST');
  renderStatus(state);
  const summary = Object.entries(state.results).map(([signal, result]) => signal + ' ' +
    (result.failed ? 'export failed' : result.accepted ? 'export accepted' : 'no export response')).join(' · ');
  message('test-status', summary, Object.values(state.results).some(result => result.failed || !result.accepted));
}));

admin('/settings').then(renderConfiguration).catch(error => message('configuration-message', error.message, true));
setInterval(() => {
  if (!document.hidden) admin('/settings').then(renderStatus).catch(() => {});
}, 3000);
