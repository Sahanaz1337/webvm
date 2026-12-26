'use strict';

const { createHash } = require('node:crypto');
const { isIP } = require('node:net');

// Expand only addresses already validated by node:net, including a dotted tail.
function ipv6Words(ip) {
  if (ip.includes('.')) {
    const last = ip.lastIndexOf(':') + 1;
    const [a, b, c, d] = ip.slice(last).split('.').map(Number);
    ip = ip.slice(0, last) + (a * 256 + b).toString(16) + ':' + (c * 256 + d).toString(16);
  }
  const [left, right] = ip.split('::');
  const head = left ? left.split(':') : [];
  const tail = right ? right.split(':') : [];
  return [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail]
    .map(word => Number.parseInt(word, 16));
}

function normalizeIp(ip, prefix = false) {
  if (typeof ip !== 'string' || ip.length > 45 || ip.includes('%')) return null;
  switch (isIP(ip)) {
    case 4:
      return 'v4:' + (prefix ? ip.slice(0, ip.lastIndexOf('.')) : ip);
    case 6: {
      const words = ipv6Words(ip);
      if (words.slice(0, 5).every(w => w === 0) && words[5] === 0xffff) {
        const bytes = [words[6] >>> 8, words[6] & 255, words[7] >>> 8, words[7] & 255];
        return 'v4:' + bytes.slice(0, prefix ? 3 : 4).join('.');
      }
      return 'v6:' + words.slice(0, prefix ? 4 : 8).map(w => w.toString(16)).join(':');
    }
    default:
      return null;
  }
}

function validText(value, maxBytes) {
  return typeof value === 'string' && value.length <= maxBytes &&
    Buffer.byteLength(value) <= maxBytes && value.trim() !== '' &&
    !/[\x00-\x1f\x7f]/.test(value);
}

// clientIp and edgeFingerprint must come from the trusted host, never headers.
// A digest binds context across requests. It does not authenticate the client.
function createRequestContext({ bindIpPrefix, bindEdgeFingerprint, bindUserAgent } = {}) {
  if (!bindIpPrefix && !bindEdgeFingerprint && !bindUserAgent) return () => undefined;
  return req => {
    const prefix = bindIpPrefix ? normalizeIp(req?.clientIp, true) : null;
    if (bindIpPrefix && !prefix) return null;
    const edge = bindEdgeFingerprint ? req?.edgeFingerprint : null;
    if (bindEdgeFingerprint && !validText(edge, 256)) return null;
    let ua = null;
    if (bindUserAgent) {
      const lower = req?.headers?.['user-agent'];
      const title = req?.headers?.['User-Agent'];
      if (lower !== undefined && title !== undefined && lower !== title) return null;
      ua = lower === undefined ? title : lower;
      if (!validText(ua, 2048)) return null;
    }
    const fields = JSON.stringify(['webvm-context-v1', prefix, edge, ua]);
    return createHash('sha256').update(fields).digest('base64url');
  };
}

module.exports = { createRequestContext, normalizeIp };
