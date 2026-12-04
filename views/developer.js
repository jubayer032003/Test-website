const controls = [...byId('faults').querySelectorAll('input')];
let busy = false;
let revision = 0;

function render(state) {
  for (const control of controls) control.checked = state.faults[control.name];
  const active = Object.values(state.faults).filter(Boolean).length;
  byId('lab-health').textContent = active ? active + ' application fault controls active' : 'Normal application operation';
  byId('frequency').textContent = state.intermittentEvery;
  const current = state.traffic;
  const rows = {
    Mode: current.mode ? current.mode + (current.active ? ' (active)' : current.pending ? ' (draining)' : ' (stopped)') : 'Idle',
    Sent: current.sent,
    Successful: current.successful,
    Failed: current.failed,
    'In flight': current.pending,
    'Average latency': current.averageMs === null ? '—' : current.averageMs + ' ms',
  };
  byId('traffic-state').replaceChildren(...Object.entries(rows).flatMap(([name, value]) => {
    const term = document.createElement('dt');
    const detail = document.createElement('dd');
    term.textContent = name;
    detail.textContent = value;
    return [term, detail];
  }));
}

async function refresh() {
  const requestedRevision = revision;
  const state = await admin('/lab');
  if (!busy && requestedRevision === revision) render(state);
}

async function change(path, method, body, notice) {
  if (busy) return;
  busy = true;
  revision++;
  try {
    render(await admin('/lab' + path, method, body));
    message('lab-status', notice);
  } catch (error) {
    message('lab-status', error.message, true);
  } finally {
    busy = false;
    refresh().catch(() => {});
  }
}

for (const input of controls) {
  input.addEventListener('change', () => change('/fault', 'PUT', { name: input.name, enabled: input.checked }, 'Fault settings updated.'));
}

function startTraffic(mode) {
  return change('/traffic', 'POST', {
    mode, rate: byId('rate').valueAsNumber, seconds: byId('seconds').valueAsNumber,
  }, 'Started ' + mode + ' traffic.');
}

for (const button of document.querySelectorAll('[data-mode]')) {
  button.addEventListener('click', () => startTraffic(button.dataset.mode));
}
byId('stop').addEventListener('click', () => change('/stop', 'POST', undefined, 'Traffic stopped. In-flight requests will finish.'));
byId('restore').addEventListener('click', () => change('/restore', 'POST', undefined, 'Application faults cleared and traffic stopped.'));
byId('recovery').addEventListener('click', () => startTraffic('recovery'));

function report(type) {
  const allowed = ['Error', 'TypeError', 'ReferenceError', 'RangeError', 'SyntaxError', 'UnhandledRejection'];
  return admin('/lab/browser-error', 'POST', { type: allowed.includes(type) ? type : 'Error' })
    .then(() => message('lab-status', 'Browser JavaScript exception reported.'))
    .catch(error => message('lab-status', error.message, true));
}

window.addEventListener('error', event => {
  if (event.error) report(event.error.name);
});
window.addEventListener('unhandledrejection', () => report('UnhandledRejection'));
byId('browser-error').addEventListener('click', () => {
  throw new TypeError('DemoShop development browser exception');
});

refresh().catch(error => message('lab-status', error.message, true));
setInterval(() => { if (!document.hidden && !busy) refresh().catch(() => {}); }, 1250);
