import { parseAllowList } from '../utils/security.js';

function parseIntEnv(raw, name, fallback) {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
    throw new Error(`config: ${name} must be a non-negative integer, got "${raw}"`);
  }
  return n;
}

// A number in [0, 1], for thresholds such as LOW_CONFIDENCE_THRESHOLD.
// Number('') is 0 and Number('abc') is NaN, so both are checked explicitly.
function parseUnitIntervalEnv(raw, name, fallback) {
  if (raw === undefined || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 1) {
    throw new Error(`config: ${name} must be a number from 0 to 1, got "${raw}"`);
  }
  return n;
}

function parseBoolEnv(raw, fallback) {
  if (raw === undefined || raw === '') return fallback;
  const v = String(raw).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(v)) return true;
  if (['false', '0', 'no', 'off'].includes(v)) return false;
  return fallback;
}

export function runtimeConfig() {
  const env = process.env;
  const nodeEnv = env.NODE_ENV || 'development';
  const isProd = nodeEnv === 'production';

  const apiKeys = parseAllowList(env.API_KEYS);
  const adminApiKeys = parseAllowList(env.ADMIN_API_KEYS);
  const authDisabled = parseBoolEnv(env.AUTH_DISABLED, false);

  if (isProd && apiKeys.length === 0 && adminApiKeys.length === 0 && !authDisabled) {
    throw new Error(
      'config: production start with no API keys configured. ' +
      'Set API_KEYS (and optionally ADMIN_API_KEYS), or explicitly set AUTH_DISABLED=true.'
    );
  }

  // Without a pepper, key digests use a constant that is public in this
  // repository, so an env or memory dump could be checked offline against
  // guessed keys. Production must set its own.
  if (isProd && !authDisabled && !String(env.API_KEY_PEPPER || '').trim()) {
    throw new Error(
      'config: production start with no API_KEY_PEPPER. ' +
      'Set it to a persistent random secret (e.g. `openssl rand -hex 32`).'
    );
  }

  return {
    nodeEnv,
    isProd,
    port: parseIntEnv(env.PORT, 'PORT', 3000),
    databaseUrl: env.DATABASE_URL || '',
    enablePostgres: parseBoolEnv(env.ENABLE_POSTGRES, false),
    databaseSsl: String(env.DATABASE_SSL || (isProd ? 'require' : 'prefer')).toLowerCase(),
    snapshotIntervalMs: parseIntEnv(env.SNAPSHOT_INTERVAL_MS, 'SNAPSHOT_INTERVAL_MS', 5 * 60 * 1000),
    apiKeys,
    adminApiKeys,
    authDisabled,
    apiKeyPepper: env.API_KEY_PEPPER || '',
    trustedProxies: parseAllowList(env.TRUSTED_PROXIES),
    debugEndpointsEnabled: parseBoolEnv(env.DEBUG_ENDPOINTS, false),
    ssePublicStreams: parseBoolEnv(env.SSE_PUBLIC_STREAMS, false),
    rateLimitRpm: parseIntEnv(env.RATE_LIMIT_RPM, 'RATE_LIMIT_RPM', 60),
    maxJsonBodyBytes: parseIntEnv(env.MAX_JSON_BODY_BYTES, 'MAX_JSON_BODY_BYTES', 1024 * 1024),
    maxIngestBodyBytes: parseIntEnv(env.MAX_INGEST_BODY_BYTES, 'MAX_INGEST_BODY_BYTES', 16 * 1024 * 1024),
    translationProvider: env.TRANSLATION_PROVIDER || 'mock',
    translationHttpBaseUrl: env.TRANSLATION_HTTP_BASE_URL || '',
    translationApiKey: env.TRANSLATION_API_KEY || '',
    translationCacheTtlMs: parseIntEnv(env.TRANSLATION_CACHE_TTL_MS, 'TRANSLATION_CACHE_TTL_MS', 3600_000),
    translationCacheMaxSize: parseIntEnv(env.TRANSLATION_CACHE_MAX_SIZE, 'TRANSLATION_CACHE_MAX_SIZE', 10000),
    modelHttpTimeoutMs: parseIntEnv(env.MODEL_HTTP_TIMEOUT_MS, 'MODEL_HTTP_TIMEOUT_MS', 4000),
    modelProviderAllowedHosts: parseAllowList(env.MODEL_PROVIDER_ALLOWED_HOSTS),
    // Off in every environment; local dev opts in explicitly (see .env.example).
    outboundAllowPrivate: parseBoolEnv(env.OUTBOUND_ALLOW_PRIVATE_HOSTS, false),
    outboundAllowInsecure: parseBoolEnv(env.OUTBOUND_ALLOW_INSECURE, false),
    // Lets admin-scoped keys send model_base_url / model_api_key on stream
    // start. Off by default; standard keys can never send them.
    allowRequestModelEndpoint: parseBoolEnv(env.ALLOW_REQUEST_MODEL_ENDPOINT, false),
    lowConfidenceThreshold: parseUnitIntervalEnv(env.LOW_CONFIDENCE_THRESHOLD, 'LOW_CONFIDENCE_THRESHOLD', 0.72),
    maxSseListeners: parseIntEnv(env.MAX_SSE_LISTENERS, 'MAX_SSE_LISTENERS', 200),
    sseIdleTimeoutMs: parseIntEnv(env.SSE_IDLE_TIMEOUT_MS, 'SSE_IDLE_TIMEOUT_MS', 300000),
    cleanupIntervalMs: parseIntEnv(env.CLEANUP_INTERVAL_MS, 'CLEANUP_INTERVAL_MS', 60 * 60 * 1000),
    retainStoppedStreamsMs: parseIntEnv(env.RETAIN_STOPPED_STREAMS_MS, 'RETAIN_STOPPED_STREAMS_MS', 24 * 60 * 60 * 1000),
    retainResolvedIncidentsMs: parseIntEnv(env.RETAIN_RESOLVED_INCIDENTS_MS, 'RETAIN_RESOLVED_INCIDENTS_MS', 7 * 24 * 60 * 60 * 1000),
    retainFeedbackMs: parseIntEnv(env.RETAIN_FEEDBACK_MS, 'RETAIN_FEEDBACK_MS', 30 * 24 * 60 * 60 * 1000),
    retainAdSessionsMs: parseIntEnv(env.RETAIN_AD_SESSIONS_MS, 'RETAIN_AD_SESSIONS_MS', 24 * 60 * 60 * 1000),
    auditLogMaxEntries: parseIntEnv(env.AUDIT_LOG_MAX_ENTRIES, 'AUDIT_LOG_MAX_ENTRIES', 10000)
  };
}
