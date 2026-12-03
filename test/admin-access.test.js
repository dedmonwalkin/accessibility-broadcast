import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

// Only standard keys: admin routes must be closed, not open.
process.env.RATE_LIMIT_RPM = '0';
process.env.ENABLE_POSTGRES = 'false';
process.env.TRANSLATION_PROVIDER = 'mock';
process.env.API_KEYS = 'standard-key';
delete process.env.ADMIN_API_KEYS;
delete process.env.AUTH_DISABLED;
process.env.DEBUG_ENDPOINTS = 'true';

const warnings = [];
const realWarn = console.warn;
console.warn = (line) => { warnings.push(String(line)); };

const { startServer } = await import('../src/server.js');

let server;
let base;
before(async () => {
  try {
    server = await startServer(0);
  } finally {
    console.warn = realWarn;
  }
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((resolve) => {
  server.closeAllConnections();
  server.close(resolve);
}));

const ADMIN_ROUTES = [
  ['GET', '/v1/admin/feedback'],
  ['GET', '/v1/admin/metrics'],
  ['POST', '/v1/admin/snapshot'],
  ['GET', '/v1/debug/state']
];

for (const [method, path] of ADMIN_ROUTES) {
  test(`${method} ${path} is 403 for a standard key when no admin key is configured`, async () => {
    const res = await fetch(`${base}${path}`, { method, headers: { Authorization: 'Bearer standard-key' } });
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: 'forbidden', required_scope: 'admin' });
  });

  test(`${method} ${path} is 401 without a key`, async () => {
    const res = await fetch(`${base}${path}`, { method });
    assert.equal(res.status, 401);
  });
}

test('startup warns once that admin routes are closed', () => {
  const matches = warnings.filter((line) => line.includes('No ADMIN_API_KEYS configured'));
  assert.equal(matches.length, 1);
});
