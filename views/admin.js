const byId = id => document.getElementById(id);
const session = fetch('/api/dev/session').then(readResponse);

async function readResponse(response) {
  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.message || 'Request failed.');
  return result.data;
}

async function admin(path, method = 'GET', body) {
  const { token } = await session;
  return readResponse(await fetch('/api/dev' + path, {
    method,
    headers: { 'x-demoshop-admin': token, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }));
}

function message(id, text, failed = false) {
  const node = byId(id);
  node.textContent = text;
  node.classList.toggle('error', failed);
}
