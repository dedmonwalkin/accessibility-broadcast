import net from 'node:net';
import { URL } from 'node:url';
import { bareHostname, isPublicUnicast } from './outbound.js';

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function isValidId(value) {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

export function requireValidId(value, field = 'id') {
  if (!isValidId(value)) {
    const err = new Error(`invalid_${field}`);
    err.statusCode = 400;
    err.code = `invalid_${field}`;
    throw err;
  }
  return value;
}

// Escape a value for safe embedding inside a <script>…</script> JSON literal.
// JSON.stringify alone is unsafe: </script>, U+2028, U+2029 all break out.
export function jsonForScript(value) {
  return JSON.stringify(value ?? '')
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
}

// Names that always mean "this machine". Everything else that is a name is
// checked after DNS resolution, at connect time (see utils/outbound.js).
function isLocalName(hostname) {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  return h === 'localhost' || h.endsWith('.localhost');
}

// Validates an operator-configured outbound base URL (model gateway,
// translation provider). This is the static half of the SSRF guard: IP
// literals must be public unicast, localhost names are refused, and https is
// required unless `allowInsecure` or the host is in `allowHosts`. DNS names
// are re-checked against their resolved addresses on every connection.
//
// Returns a sanitized URL string. Throws if the URL is unsafe.
export function validateOutboundBaseUrl(value, opts = {}) {
  const { allowInsecure = false, allowPrivate = false, allowHosts = [] } = opts;
  if (!value) return '';
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('outbound_url_invalid');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('outbound_url_protocol_not_allowed');
  }
  if (url.username || url.password) {
    throw new Error('outbound_url_embedded_credentials');
  }
  const host = bareHostname(url);
  const hostAllowed = allowHosts.includes(host);
  if (url.protocol === 'http:' && !allowInsecure && !hostAllowed) {
    throw new Error('outbound_url_http_not_allowed');
  }
  if (!allowPrivate && !hostAllowed) {
    const literal = net.isIP(host) !== 0;
    if ((literal && !isPublicUnicast(host)) || (!literal && isLocalName(host))) {
      throw new Error('outbound_url_private_host_not_allowed');
    }
  }
  return url.toString().replace(/\/$/, '');
}

export function parseAllowList(raw) {
  if (!raw) return [];
  return String(raw).split(',').map((s) => s.trim()).filter(Boolean);
}
