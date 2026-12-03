import test from 'node:test';
import assert from 'node:assert/strict';
import { runtimeConfig } from '../src/config/runtime.js';

// Runs `fn` with only the given env vars changed, then restores process.env.
function withEnv(vars, fn) {
  const saved = { ...process.env };
  try {
    for (const [key, value] of Object.entries(vars)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return fn();
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}

test('production refuses to start without API_KEY_PEPPER', () => {
  for (const pepper of [undefined, '', '   ']) {
    withEnv({ NODE_ENV: 'production', API_KEYS: 'k', API_KEY_PEPPER: pepper, AUTH_DISABLED: undefined }, () => {
      assert.throws(() => runtimeConfig(), /API_KEY_PEPPER/, JSON.stringify(pepper));
    });
  }
});

test('production starts with a pepper, and development does not need one', () => {
  withEnv({ NODE_ENV: 'production', API_KEYS: 'k', API_KEY_PEPPER: 'secret', AUTH_DISABLED: undefined }, () => {
    assert.equal(runtimeConfig().apiKeyPepper, 'secret');
  });
  withEnv({ NODE_ENV: 'development', API_KEYS: 'k', API_KEY_PEPPER: undefined }, () => {
    assert.equal(runtimeConfig().apiKeyPepper, '');
  });
});

test('LOW_CONFIDENCE_THRESHOLD accepts numbers from 0 to 1', () => {
  const cases = [
    [undefined, 0.72],
    ['', 0.72],
    ['0', 0],
    ['0.5', 0.5],
    ['1', 1],
    [' 0.9 ', 0.9]
  ];
  for (const [raw, expected] of cases) {
    withEnv({ NODE_ENV: 'development', LOW_CONFIDENCE_THRESHOLD: raw }, () => {
      assert.equal(runtimeConfig().lowConfidenceThreshold, expected, JSON.stringify(raw));
    });
  }
});

test('LOW_CONFIDENCE_THRESHOLD rejects anything else', () => {
  for (const raw of ['abc', 'NaN', 'Infinity', '-0.1', '1.01', '72', '0.7x']) {
    withEnv({ NODE_ENV: 'development', LOW_CONFIDENCE_THRESHOLD: raw }, () => {
      assert.throws(() => runtimeConfig(), /LOW_CONFIDENCE_THRESHOLD/, raw);
    });
  }
});
