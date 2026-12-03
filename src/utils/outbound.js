import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

// Outbound HTTP for the model gateway and translation providers.
//
// A URL check alone cannot stop SSRF: a public-looking name can resolve to
// 169.254.169.254 or 10.x, and a redirect can point anywhere. So every
// request here:
//   1. rejects IP-literal hosts that are not public unicast,
//   2. resolves DNS names itself, rejects the request if ANY resolved address
//      is not public unicast, and connects to the vetted address (the socket
//      uses the result of this lookup, so there is no second resolution to
//      race), keeping the original Host header and TLS SNI,
//   3. never follows redirects: any 3xx is an error.
// `allowPrivate` turns off 1 and 2 (explicit opt-in for dev or a same-cluster
// gateway). It never turns off 3.

// Every range that is not ordinary public unicast (IANA special-purpose
// registries, plus multicast and reserved space).
const NON_PUBLIC_V4 = [
  ['0.0.0.0', 8],        // "this network", includes 0.0.0.0
  ['10.0.0.0', 8],       // private
  ['100.64.0.0', 10],    // carrier-grade NAT
  ['127.0.0.0', 8],      // loopback
  ['169.254.0.0', 16],   // link-local, cloud metadata
  ['172.16.0.0', 12],    // private
  ['192.0.0.0', 24],     // IETF protocol assignments
  ['192.0.2.0', 24],     // TEST-NET-1
  ['192.88.99.0', 24],   // 6to4 relay anycast
  ['192.168.0.0', 16],   // private
  ['198.18.0.0', 15],    // benchmarking
  ['198.51.100.0', 24],  // TEST-NET-2
  ['203.0.113.0', 24],   // TEST-NET-3
  ['224.0.0.0', 4],      // multicast
  ['240.0.0.0', 4]       // reserved, includes broadcast
];

const NON_PUBLIC_V6 = [
  ['::', 96],            // unspecified, loopback, IPv4-compatible
  // IPv4-mapped (::ffff:0:0/96) is unwrapped and checked as IPv4 below.
  ['64:ff9b::', 96],     // NAT64
  ['64:ff9b:1::', 48],   // local-use NAT64
  ['100::', 64],         // discard-only
  ['2001::', 23],        // IETF protocol assignments (Teredo, ORCHID, benchmarking)
  ['2001:db8::', 32],    // documentation
  ['2002::', 16],        // 6to4
  ['fc00::', 7],         // unique local
  ['fe80::', 10],        // link-local
  ['fec0::', 10],        // deprecated site-local
  ['ff00::', 8]          // multicast
];

// Separate lists: a BlockList matches IPv4 addresses against IPv6 rules too.
const blockedV4 = new net.BlockList();
for (const [addr, prefix] of NON_PUBLIC_V4) blockedV4.addSubnet(addr, prefix, 'ipv4');
const blockedV6 = new net.BlockList();
for (const [addr, prefix] of NON_PUBLIC_V6) blockedV6.addSubnet(addr, prefix, 'ipv6');

function outboundError(code, message) {
  const err = new Error(message ? `${code}: ${message}` : code);
  err.code = code;
  return err;
}

// "::ffff:127.0.0.1" or "::ffff:7f00:1" -> "127.0.0.1"; anything else -> null.
function expandV6(address) {
  let text = address.toLowerCase();
  // Trailing dotted IPv4 becomes two hex groups.
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted) {
    const [a, b, c, d] = dotted[1].split('.').map(Number);
    text = text.slice(0, -dotted[1].length) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = text.includes('::') ? text.split('::') : [text, null];
  const headGroups = head ? head.split(':') : [];
  const tailGroups = tail ? tail.split(':') : [];
  const fill = tail === null ? 0 : 8 - headGroups.length - tailGroups.length;
  const groups = [...headGroups, ...Array(Math.max(fill, 0)).fill('0'), ...tailGroups];
  return groups.length === 8 ? groups.map((g) => parseInt(g || '0', 16)) : null;
}

function unwrapMappedV4(address) {
  const g = expandV6(address);
  if (!g) return null;
  if (g.slice(0, 5).some((x) => x !== 0) || g[5] !== 0xffff) return null;
  return [g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255].join('.');
}

// True only for an IP address in ordinary public unicast space.
export function isPublicUnicast(address) {
  const raw = String(address || '').replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const family = net.isIP(raw);
  if (family === 4) return !blockedV4.check(raw, 'ipv4');
  if (family === 6) {
    const mapped = unwrapMappedV4(raw);
    if (mapped) return !blockedV4.check(mapped, 'ipv4');
    return !blockedV6.check(raw, 'ipv6');
  }
  return false;
}

// Hostname from a URL without IPv6 brackets.
export function bareHostname(url) {
  return url.hostname.replace(/^\[|\]$/g, '');
}

// A `lookup` for net/tls connect that refuses non-public addresses. `resolve`
// is injectable so tests can stub DNS; it has the dns.lookup signature.
export function createGuardedLookup({ resolve = dns.lookup } = {}) {
  return function guardedLookup(hostname, options, callback) {
    if (typeof options === 'function') {
      callback = options;
      options = {};
    }
    const family = typeof options === 'number' ? options : (options?.family || 0);
    resolve(hostname, { all: true, family }, (err, addresses) => {
      if (err) return callback(err);
      const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: net.isIP(addresses) }];
      if (list.length === 0) {
        return callback(outboundError('outbound_dns_no_address', hostname));
      }
      // Reject if any answer is non-public: an attacker controlling DNS could
      // otherwise mix a public and a private record.
      const bad = list.find((entry) => !isPublicUnicast(entry.address));
      if (bad) {
        return callback(outboundError('outbound_address_not_allowed', `${hostname} resolves to ${bad.address}`));
      }
      if (options?.all) return callback(null, list);
      return callback(null, list[0].address, list[0].family);
    });
  };
}

const DEFAULT_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

// fetch-like POST/GET with the guards above. Resolves to
// { ok, status, headers, json(), text() } after reading the body.
export function guardedRequest(target, options = {}) {
  const {
    method = 'GET',
    headers = {},
    body,
    signal,
    allowPrivate = false,
    resolve,
    maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES
  } = options;

  return new Promise((resolvePromise, reject) => {
    let url;
    try {
      url = new URL(String(target));
    } catch {
      return reject(outboundError('outbound_url_invalid'));
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      return reject(outboundError('outbound_url_protocol_not_allowed'));
    }
    if (url.username || url.password) {
      return reject(outboundError('outbound_url_embedded_credentials'));
    }

    const host = bareHostname(url);
    const isLiteral = net.isIP(host) !== 0;
    // Node skips `lookup` for IP literals, so check them here.
    if (!allowPrivate && isLiteral && !isPublicUnicast(host)) {
      return reject(outboundError('outbound_address_not_allowed', host));
    }

    const transport = url.protocol === 'https:' ? https : http;
    const reqOptions = {
      method,
      headers,
      signal,
      // A fresh agent per request so a pooled socket to some other address
      // is never reused.
      agent: false
    };
    if (!allowPrivate && !isLiteral) reqOptions.lookup = createGuardedLookup({ resolve });

    const req = transport.request(url, reqOptions, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400) {
        res.resume();
        req.destroy();
        return reject(outboundError('outbound_redirect_refused', String(status)));
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxResponseBytes) {
          req.destroy(outboundError('outbound_response_too_large'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolvePromise({
          ok: status >= 200 && status < 300,
          status,
          headers: res.headers,
          async text() { return text; },
          async json() { return JSON.parse(text); }
        });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

// The transport the providers use. Tests replace it with a stub; production
// code never calls setOutboundTransport.
let transport = guardedRequest;

export function outboundFetch(url, options) {
  return transport(url, options);
}

export function setOutboundTransport(fn) {
  const previous = transport;
  transport = fn || guardedRequest;
  return () => { transport = previous; };
}
