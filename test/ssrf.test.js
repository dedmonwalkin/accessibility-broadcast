import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { validateOutboundBaseUrl } from '../src/utils/security.js';
import { createGuardedLookup, guardedRequest, isPublicUnicast } from '../src/utils/outbound.js';
import { runtimeConfig } from '../src/config/runtime.js';

// Addresses an attacker would aim an outbound call at.
const BLOCKED_URLS = [
  'http://[::1]',
  'http://0.0.0.0',
  'http://100.64.0.1',
  'http://[::ffff:127.0.0.1]',
  'http://169.254.169.254',
  'http://10.0.0.1',
  'http://127.0.0.1',
  'http://2130706433',          // decimal 127.0.0.1
  'http://0x7f.1',              // hex shorthand for 127.0.0.1
  'http://172.16.0.1',
  'http://192.168.1.1',
  'http://[fd00::1]',
  'http://[fe80::1]',
  'http://[::ffff:a9fe:a9fe]',  // mapped 169.254.169.254, hex form
  'http://[64:ff9b::a00:1]',    // NAT64 of 10.0.0.1
  'http://224.0.0.1',
  'http://255.255.255.255'
];

for (const url of BLOCKED_URLS) {
  test(`config check rejects ${url}`, () => {
    // allowInsecure isolates the address check from the https rule.
    assert.throws(() => validateOutboundBaseUrl(url, { allowInsecure: true }),
      /outbound_url_private_host_not_allowed/);
  });

  test(`connect-time guard rejects ${url}`, async () => {
    await assert.rejects(() => guardedRequest(`${url}/v1/models/transcribe`, { method: 'POST', body: '{}' }),
      { code: 'outbound_address_not_allowed' });
  });
}

test('localhost names are rejected at config time', () => {
  for (const url of ['http://localhost:4011', 'http://LOCALHOST.', 'http://gateway.localhost']) {
    assert.throws(() => validateOutboundBaseUrl(url, { allowInsecure: true }),
      /outbound_url_private_host_not_allowed/, url);
  }
});

test('isPublicUnicast classifies addresses', () => {
  const cases = [
    ['8.8.8.8', true],
    ['93.184.215.14', true],
    ['2606:4700:4700::1111', true],
    ['::ffff:8.8.8.8', true],
    ['10.0.0.5', false],
    ['::ffff:7f00:1', false],
    ['0:0:0:0:0:ffff:127.0.0.1', false],
    ['::', false],
    ['2001:db8::1', false],
    ['2002:7f00:1::', false],
    ['not-an-ip', false]
  ];
  for (const [address, expected] of cases) {
    assert.equal(isPublicUnicast(address), expected, address);
  }
});

function stubResolver(answers) {
  const calls = [];
  const resolve = (hostname, options, callback) => {
    calls.push(hostname);
    const list = answers[hostname];
    if (!list) return callback(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }));
    callback(null, list.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));
  };
  return { resolve, calls };
}

test('a DNS name resolving to a private address is refused before connecting', async () => {
  const dns = stubResolver({ 'gateway.example': ['10.0.0.5'] });
  await assert.rejects(
    () => guardedRequest('https://gateway.example/v1/models/transcribe', { method: 'POST', body: '{}', resolve: dns.resolve }),
    (err) => {
      assert.equal(err.code, 'outbound_address_not_allowed');
      assert.match(err.message, /10\.0\.0\.5/);
      return true;
    }
  );
  assert.deepEqual(dns.calls, ['gateway.example']);
});

test('a DNS answer mixing public and private addresses is refused', async () => {
  const dns = stubResolver({ 'gateway.example': ['93.184.215.14', '169.254.169.254'] });
  await assert.rejects(
    () => guardedRequest('http://gateway.example/', { resolve: dns.resolve }),
    { code: 'outbound_address_not_allowed' }
  );
});

test('a DNS name resolving to a public address is accepted and pinned', async () => {
  const dns = stubResolver({ 'gateway.example': ['93.184.215.14'] });
  const lookup = createGuardedLookup({ resolve: dns.resolve });

  const single = await new Promise((resolve, reject) => {
    lookup('gateway.example', {}, (err, address, family) => (err ? reject(err) : resolve({ address, family })));
  });
  assert.deepEqual(single, { address: '93.184.215.14', family: 4 });

  const all = await new Promise((resolve, reject) => {
    lookup('gateway.example', { all: true }, (err, list) => (err ? reject(err) : resolve(list)));
  });
  assert.deepEqual(all, [{ address: '93.184.215.14', family: 4 }]);
  assert.equal(validateOutboundBaseUrl('https://gateway.example/v1'), 'https://gateway.example/v1');
});

test('a 302 to 127.0.0.1 is refused and never followed', async () => {
  let secretHits = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/secret') {
      secretHits += 1;
      res.end('{"leaked":true}');
      return;
    }
    res.writeHead(302, { Location: `http://127.0.0.1:${server.address().port}/secret` });
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    // allowPrivate only so the test can reach its own local server; redirects
    // are refused regardless.
    await assert.rejects(
      () => guardedRequest(`http://127.0.0.1:${server.address().port}/v1/models/transcribe`,
        { method: 'POST', body: '{}', allowPrivate: true }),
      { code: 'outbound_redirect_refused' }
    );
    assert.equal(secretHits, 0);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('private and plain-http outbound are off by default in every environment', () => {
  const saved = { ...process.env };
  try {
    for (const nodeEnv of ['development', 'test', 'production']) {
      process.env.NODE_ENV = nodeEnv;
      process.env.API_KEYS = 'k';
      process.env.API_KEY_PEPPER = 'test-pepper';
      delete process.env.OUTBOUND_ALLOW_PRIVATE_HOSTS;
      delete process.env.OUTBOUND_ALLOW_INSECURE;
      delete process.env.ALLOW_REQUEST_MODEL_ENDPOINT;
      const rt = runtimeConfig();
      assert.equal(rt.outboundAllowPrivate, false, nodeEnv);
      assert.equal(rt.outboundAllowInsecure, false, nodeEnv);
      assert.equal(rt.allowRequestModelEndpoint, false, nodeEnv);
    }
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
});
