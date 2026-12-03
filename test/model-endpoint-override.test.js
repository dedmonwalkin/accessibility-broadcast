import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

// model_base_url / model_api_key decide where this server calls out and with
// what credential, so they are operator-only.
process.env.RATE_LIMIT_RPM = '0';
process.env.ENABLE_POSTGRES = 'false';
process.env.TRANSLATION_PROVIDER = 'mock';
process.env.API_KEYS = 'standard-key';
process.env.ADMIN_API_KEYS = 'admin-key';
delete process.env.AUTH_DISABLED;
delete process.env.ALLOW_REQUEST_MODEL_ENDPOINT;

const { startServer } = await import('../src/server.js');

let server;
let base;
before(async () => { server = await startServer(0); base = `http://127.0.0.1:${server.address().port}`; });
after(() => new Promise((resolve) => {
  delete process.env.ALLOW_REQUEST_MODEL_ENDPOINT;
  server.closeAllConnections();
  server.close(resolve);
}));

async function call(method, path, key, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, body: await res.json() };
}

async function startWith(key, extra) {
  const created = await call('POST', '/v1/streams', key, { name: 'Override test', model_provider: 'http' });
  assert.equal(created.status, 201);
  return call('POST', `/v1/streams/${created.body.id}/start`, key, {
    protocol: 'rtmp',
    source_url: 'rtmp://encoder.example/live',
    model_provider: 'http',
    ...extra
  });
}

const OVERRIDES = [
  ['model_base_url', { model_base_url: 'http://169.254.169.254/latest/meta-data' }],
  ['model_api_key', { model_api_key: 'attacker-key' }],
  ['both', { model_base_url: 'https://gateway.example', model_api_key: 'k' }]
];

const CASES = [
  // [flag, key, expected status]
  ['off', 'standard-key', 403],
  ['off', 'admin-key', 403],
  ['on', 'standard-key', 403]
];

for (const [flag, key, expected] of CASES) {
  for (const [label, extra] of OVERRIDES) {
    test(`${label} with flag ${flag} and ${key} is refused`, async () => {
      if (flag === 'on') process.env.ALLOW_REQUEST_MODEL_ENDPOINT = 'true';
      else delete process.env.ALLOW_REQUEST_MODEL_ENDPOINT;
      const res = await startWith(key, extra);
      assert.equal(res.status, expected);
      assert.equal(res.body.error, 'model_endpoint_override_forbidden');
    });
  }
}

test('an admin key may override the gateway when the operator enables it', async () => {
  process.env.ALLOW_REQUEST_MODEL_ENDPOINT = 'true';
  try {
    // No timeline, so the real provider is built (URL validated) but not called.
    const res = await startWith('admin-key', { model_base_url: 'https://gateway.example', model_api_key: 'k' });
    assert.equal(res.status, 200);
  } finally {
    delete process.env.ALLOW_REQUEST_MODEL_ENDPOINT;
  }
});

test('without an override a standard key gets the operator gateway (none configured here)', async () => {
  const res = await startWith('standard-key', {});
  assert.equal(res.status, 503);
  assert.equal(res.body.error, 'model_provider_misconfigured');
  assert.equal(res.body.reason, 'missing_base_url');
});
