'use strict';
/**
 * Reference server for Sahanaz WebVM low-request anti-crawl attestation (Node).
 * Session tokens use Ed25519. Client telemetry is untrusted. In strict mode a
 * trusted server component must authorize each new session with a one-use ticket.
 */
const crypto = require('crypto');
const { createRequestContext, normalizeIp } = require('./request-context');

function bounded(name, value, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError('Invalid ' + name + ', expected an integer in ' + min + '..' + max);
  }
  return value;
}

const DEFAULT_WEIGHTS = {
  webdriver: 30, headlessUA: 30, plugins: 10, isTrusted: 15, envConsistency: 20,
  cdp: 35, stealthOverride: 25, behaviorEntropy: 25,
  devtools: 40, debuggerTiming: 30, stackCheck: 20
};

function b64u(buf) { return Buffer.from(buf).toString('base64url'); }

function generateKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  };
}

function computeServerScore(bits, weights = DEFAULT_WEIGHTS) {
  let score = 0;
  for (const k of Object.keys(bits || {})) {
    if (bits[k] && weights[k] != null) score += weights[k];
  }
  return score;
}

function riskLevel(score, risk = { low: 30, medium: 60, high: 80, critical: 95 }) {
  if (score >= risk.critical) return 'critical';
  if (score >= risk.high) return 'high';
  if (score >= risk.medium) return 'medium';
  return 'low';
}

function signToken(privateKeyPem, claims, ttlSeconds = 600) {
  const now = Math.floor(Date.now() / 1000);
  const payload = { v: 1, iat: now, exp: now + ttlSeconds, jti: crypto.randomBytes(8).toString('hex'), ...claims };
  const body = b64u(JSON.stringify(payload));
  const sig = crypto.sign(null, Buffer.from(body), crypto.createPrivateKey(privateKeyPem));
  return body + '.' + b64u(sig);
}

function verifyToken(publicKeyPem, token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) throw new Error('malformed token');
  const ok = crypto.verify(null, Buffer.from(parts[0]), crypto.createPublicKey(publicKeyPem), Buffer.from(parts[1], 'base64url'));
  if (!ok) throw new Error('bad signature');
  const claims = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  if (claims.exp && Math.floor(Date.now() / 1000) > claims.exp) throw new Error('token expired');
  return claims;
}

function decodeAttestFull(header) {
  if (!header) return null;
  try {
    const s = String(header).replace(/-/g, '+').replace(/_/g, '/');
    const obj = JSON.parse(Buffer.from(s, 'base64').toString('utf8'));
    if (!obj || !obj.b || typeof obj.b !== 'object' || Array.isArray(obj.b)) return null;
    return obj;
  } catch (e) { return null; }
}

function decodeAttest(header) {
  const obj = decodeAttestFull(header);
  return obj ? obj.b : null;
}

// The server authenticates its configured difficulty and optional host binding.
// solution valid when sha256(nonce + ':' + solution) has >= difficulty leading zero bits.
function challengeMac(hmacKey, body, difficulty, context) {
  const data = JSON.stringify([body, difficulty, context ?? null]);
  return crypto.createHmac('sha256', hmacKey).update(data).digest().subarray(0, 16);
}

function makeNonce(hmacKey, difficulty, context) {
  const body = Date.now() + '.' + crypto.randomBytes(8).toString('hex');
  const mac = challengeMac(hmacKey, body, difficulty, context).toString('hex');
  return body + '.' + mac + '.' + difficulty;
}

function verifyPow(hmacKey, nonce, solution, difficulty, context) {
  if (!nonce || !solution) return false;
  const parts = String(nonce).split('.');
  if (parts.length !== 4) return false;
  const [ts, rnd, mac, declared] = parts;
  if (!Number.isSafeInteger(difficulty) || difficulty < 1 || difficulty > 32 ||
      declared !== String(difficulty) || !/^[a-f0-9]{32}$/.test(mac)) return false;
  const expect = challengeMac(hmacKey, ts + '.' + rnd, difficulty, context);
  if (!crypto.timingSafeEqual(expect, Buffer.from(mac, 'hex'))) return false;
  const age = Date.now() - Number(ts);
  if (!(age >= -5000 && age < 120000)) return false;
  const hash = crypto.createHash('sha256').update(nonce + ':' + solution).digest();
  return countLeadingZeroBits(hash) >= difficulty;
}

function leadingZeros(input) { return countLeadingZeroBits(Buffer.isBuffer(input) ? input : crypto.createHash('sha256').update(input).digest()); }

function countLeadingZeroBits(buf) {
  let n = 0;
  for (const byte of buf) {
    if (byte === 0) { n += 8; continue; }
    n += 8 - Math.floor(Math.log2(byte)) - 1;
    break;
  }
  return n;
}

function solvePow(nonce, difficulty) {
  for (let i = 0; ; i++) {
    const s = nonce + ':' + i;
    if (countLeadingZeroBits(crypto.createHash('sha256').update(s).digest()) >= difficulty) return String(i);
  }
}

function validSignal(payload, maxAge) {
  return !!payload && typeof payload.r === 'string' && payload.r.length >= 16 &&
    Number.isSafeInteger(payload.t) && Math.abs(Date.now() - payload.t) <= maxAge;
}

function digest(value) {
  return crypto.createHash('sha256').update(value).digest('base64url');
}

function hasScope(scope) {
  return typeof scope === 'string' && scope.trim().length > 0;
}

function requestBinding(request, getContext) {
  const { method, path, scope } = request;
  const context = getContext(request);
  if (context === null || !hasScope(scope) || typeof method !== 'string' || !method.trim() ||
      typeof path !== 'string' || !path.startsWith('/')) return null;
  return digest(JSON.stringify([method.toUpperCase(), path, scope, context]));
}

// Synchronous check-and-delete is local to one guard. A cluster needs sticky
// routing or a shared atomic store. Restarting a guard forgets pending tickets.
function runtimeTickets(maxAge, limit, maxBytes, getContext) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Invalid runtimeTicketLimit');
  const pending = new Map();

  // Trusted server API only. Call after independent application authentication.
  // scope must come from the server session. Never expose an open ticket issuer.
  function issue(request) {
    const binding = requestBinding(request, getContext);
    const { attestHeader } = request;
    if (!binding || typeof attestHeader !== 'string' || Buffer.byteLength(attestHeader) > maxBytes ||
        !validSignal(decodeAttestFull(attestHeader), maxAge)) {
      throw new TypeError('Expected method, path, authenticated scope, configured context and a fresh attestHeader within the byte limit');
    }
    const now = Date.now();
    if (pending.size >= limit) {
      for (const [id, item] of pending) if (now >= item.expires) pending.delete(id);
      if (pending.size >= limit) throw new Error('Runtime ticket capacity reached');
    }
    const ticket = crypto.randomBytes(32).toString('base64url');
    pending.set(ticket, {
      binding, signal: digest(attestHeader), expires: now + Math.min(maxAge, 60000)
    });
    return ticket;
  }

  function consume(key, request, signal) {
    const item = pending.get(key);
    if (!item) return false;
    pending.delete(key);
    return Date.now() < item.expires && item.binding === requestBinding(request, getContext) &&
      item.signal === signal;
  }

  return { issue, consume };
}

function createGuard(opts = {}) {
  const keys = opts.keys || generateKeys();
  const privateKey = opts.privateKey || keys.privateKey;
  const publicKey = opts.publicKey || keys.publicKey;
  const hmacKey = opts.hmacKey || crypto.randomBytes(32).toString('hex');
  const weights = opts.weights || DEFAULT_WEIGHTS;
  const ttl = opts.ttlSeconds || 600;
  const riskThresholds = opts.risk || { low: 30, medium: 60, high: 80, critical: 95 };
  const responsePolicy = opts.response || { low: 'allow', medium: 'challenge', high: 'decoy', critical: 'deny' };
  const maxPowDifficulty = bounded('maxPowDifficulty', opts.maxPowDifficulty ?? 24, 1, 32);
  const powDifficulty = bounded('powDifficulty', opts.powDifficulty ?? 12, 1, maxPowDifficulty);
  const powEnabled = opts.powEnabled !== false;
  const challengeStatus = bounded('challengeStatus', opts.challengeStatus ?? 428, 400, 499);
  const attestMaxBytes = bounded('attestMaxBytes', opts.attestMaxBytes ?? 2048, 1, 1048576);
  const getContext = createRequestContext(opts);
  const ipLimit = bounded('ipLimit', opts.ipLimit ?? 240, 1, 2147483647);
  const tokenLimit = bounded('tokenLimit', opts.tokenLimit ?? 120, 1, 2147483647);
  const cookieName = opts.cookieName || '__sa_t';
  const cookieSuffix = `; Path=/; HttpOnly; SameSite=${opts.sameSite || 'Lax'}${opts.secure === false ? '' : '; Secure'}; Max-Age=${ttl}`;
  const headerName = opts.headerName || 'X-SA-Attest';
  const requireRuntimeProof = !!opts.requireRuntimeProof;
  const requireRuntimeSignal = requireRuntimeProof || !!opts.requireRuntimeSignal;
  const maxAttestAgeMs = opts.maxAttestAgeMs ?? 90000;
  if (requireRuntimeSignal && (!Number.isSafeInteger(maxAttestAgeMs) || maxAttestAgeMs < 1)) {
    throw new RangeError('Invalid maxAttestAgeMs');
  }
  const tickets = requireRuntimeProof &&
    runtimeTickets(maxAttestAgeMs, opts.runtimeTicketLimit ?? 4096, attestMaxBytes, getContext);
  const bindFingerprint = !!opts.bindFingerprint;
  const fingerprintHeader = opts.fingerprintHeader || 'X-SA-Fp';
  const buckets = new Map();

  function checkRate(key, limitPerMin) {
    if (opts.rateLimitEnabled === false) return true;
    const now = Date.now();
    // Fixed windows, kept in insertion order. Discard expired keys even when
    // that particular client does not return. No background timers.
    for (const [id, bucket] of buckets) {
      if (now - bucket.start < 60000) break;
      buckets.delete(id);
    }
    let b = buckets.get(key);
    if (!b) { b = { start: now, count: 0 }; buckets.set(key, b); }
    b.count++;
    return b.count <= limitPerMin;
  }

  function issueTokenForClaims(claims) { return signToken(privateKey, claims, ttl); }

  /**
   * Input: { method, path, headers, scope, clientIp, edgeFingerprint }.
   * The host resolves clientIp and edgeFingerprint and, in strict mode,
   * derives scope from its own authenticated session on every request.
   * Returns { status, headers, body, decision }.
   */
  function handle(req) {
    const headers = req.headers || {};
    // The host resolves trusted proxies. Do not derive network identity from raw headers.
    const ip = normalizeIp(req.clientIp) ?? 'unknown';
    const cookies = parseCookies(headers.cookie || '');
    const token = cookies[cookieName];

    if (!checkRate('ip:' + ip, ipLimit)) {
      return { status: 429, headers: {}, body: { error: 'rate_limited' }, decision: 'deny' };
    }

    const context = getContext(req);
    if (context === null) {
      return { status: 403, headers: {}, body: { error: 'request_context_required' }, decision: 'deny' };
    }

    let claims = null;
    if (token) {
      try {
        claims = verifyToken(publicKey, token);
      } catch (e) { claims = null; }
    }

    if (claims) {
      if (requireRuntimeProof && (!hasScope(req.scope) || claims.runtimeScope !== digest(req.scope))) {
        return { status: 403, headers: {}, body: { error: 'runtime_scope_required' }, decision: 'deny' };
      }
      if (claims.context !== context) {
        return { status: 403, headers: {}, body: { error: 'request_context_mismatch' }, decision: 'deny' };
      }
      if (!checkRate('tok:' + claims.sid, tokenLimit)) {
        return { status: 429, headers: {}, body: { error: 'rate_limited' }, decision: 'deny' };
      }
      const policy = responsePolicy[riskLevel(claims.risk, riskThresholds)] || 'allow';
      if (policy === 'decoy') return { status: 200, headers: {}, body: { decoy: true, data: opts.decoyData || null }, decision: 'decoy', claims };
      if (policy === 'deny') return { status: 403, headers: {}, body: { error: 'forbidden' }, decision: 'deny', claims };
      return { status: 200, headers: {}, body: { ok: true }, decision: policy, claims };
    }

    // No valid token: attest header present?
    const attestHeader = headers[headerName] || headers[headerName.toLowerCase()];
    if (attestHeader !== undefined && typeof attestHeader !== 'string') {
      return { status: 400, headers: {}, body: { error: 'invalid_attestation' }, decision: 'deny' };
    }
    if (attestHeader !== undefined && Buffer.byteLength(attestHeader) > attestMaxBytes) {
      return { status: 431, headers: {}, body: { error: 'attestation_too_large' }, decision: 'deny' };
    }
    const rawAttest = decodeAttestFull(attestHeader);
    if (rawAttest) {
      const attest = rawAttest.b;
      // Presence and freshness are telemetry checks only, never authorization.
      if (requireRuntimeSignal && !validSignal(rawAttest, maxAttestAgeMs)) {
        return { status: 403, headers: {}, body: { error: 'runtime_proof_required' }, decision: 'deny' };
      }
      if (bindFingerprint) {
        const fp = headers[fingerprintHeader] || headers[fingerprintHeader.toLowerCase()];
        if (!rawAttest.fph || !fp || String(fp) !== String(rawAttest.fph)) {
          return { status: 403, headers: {}, body: { error: 'fingerprint_mismatch' }, decision: 'deny' };
        }
      }
      if (requireRuntimeProof) {
        const ticket = headers['x-sa-ticket'] || headers['X-SA-Ticket'];
        if (typeof attestHeader !== 'string' || !tickets.consume(ticket, req, digest(attestHeader))) {
          return { status: 403, headers: {}, body: { error: 'runtime_ticket_required' }, decision: 'deny' };
        }
      }
      let score = computeServerScore(attest, weights); // server recomputes, ignores client score
      if (rawAttest.d) score = Math.max(score, riskThresholds.high); // client VM self-defense tripped
      const level = riskLevel(score, riskThresholds);
      if (level === 'high' || level === 'critical') {
        if (requireRuntimeProof || !powEnabled) {
          return { status: 403, headers: {}, body: { error: 'forbidden' }, decision: 'deny' };
        }
        const ch = makeNonce(hmacKey, powDifficulty, context);
        return {
          status: challengeStatus,
          headers: { 'x-sa-challenge': ch },
          body: { challenge: ch, difficulty: powDifficulty },
          decision: 'challenge',
          meta: { score }
        };
      }
      const tok = issueTokenForClaims({
        sid: crypto.randomBytes(6).toString('hex'), risk: score, context,
        fph: bindFingerprint ? rawAttest.fph : undefined,
        runtimeScope: requireRuntimeProof ? digest(req.scope) : undefined
      });
      return {
        status: 200,
        headers: { 'set-cookie': `${cookieName}=${tok}${cookieSuffix}` },
        body: { ok: true, score },
        decision: 'issued',
        token: tok
      };
    }

    // Neither anonymous access nor the legacy challenge can authorize a strict session.
    if (requireRuntimeProof) {
      return { status: 403, headers: {}, body: { error: 'runtime_ticket_required' }, decision: 'deny' };
    }

    // PoW retry
    const chHeader = headers['x-sa-challenge'] || headers['X-SA-Challenge'];
    const powSol = headers['x-sa-pow'] || headers['X-SA-PoW'];
    if (chHeader && powSol) {
      if (powEnabled && verifyPow(hmacKey, chHeader, String(powSol), powDifficulty, context)) {
        const tok = issueTokenForClaims({ sid: crypto.randomBytes(6).toString('hex'), risk: 0, pow: true, context });
        return { status: 200, headers: { 'set-cookie': `${cookieName}=${tok}${cookieSuffix}` }, body: { ok: true, powVerified: true }, decision: 'pow-ok', token: tok };
      }
      return { status: 403, headers: {}, body: { error: 'bad_pow' }, decision: 'deny' };
    }

    // Anonymous: allow with low trust (caller policy can tighten)
    return { status: 200, headers: {}, body: { ok: true, anonymous: true }, decision: 'anonymous' };
  }

  const guard = { handle, keys, publicKey, privateKey, solvePow };
  if (requireRuntimeProof) guard.issueRuntimeTicket = tickets.issue;
  return guard;
}

function parseCookies(str) {
  const out = {};
  for (const part of String(str).split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  return out;
}


function createGuardFromConfig(cfg = {}, opts = {}) {
  // A project file and the CLI must apply the same preset and override rules.
  // Keep accepting low-level partial server settings without a project profile.
  if (Object.hasOwn(cfg, 'strength') || Object.hasOwn(cfg, 'overrides')) {
    cfg = require('../config/resolve').resolveConfigObject(cfg);
  }
  const items = (cfg.detectors && cfg.detectors.items) || {};
  const weights = {};
  for (const [k, v] of Object.entries(items)) if (typeof v.weight === 'number') weights[k] = v.weight;
  const p = cfg.protocol || {};
  const t = p.token || {};
  const aa = cfg.defense && cfg.defense.virtualDebug ? cfg.defense.virtualDebug.antiLLM || {} : {};
  const rl = cfg.server && cfg.server.rateLimit ? cfg.server.rateLimit : {};
  const fpEnabled = p.fingerprintHeader && p.fingerprintHeader.enabled !== false;
  return createGuard(Object.assign({
    weights: Object.keys(weights).length ? Object.assign({}, DEFAULT_WEIGHTS, weights) : DEFAULT_WEIGHTS,
    ttlSeconds: t.ttlSeconds || 600,
    cookieName: (t.cookie && t.cookie.name) || '__sa_t',
    sameSite: t.cookie ? t.cookie.sameSite : 'Lax',
    secure: t.cookie ? t.cookie.secure : true,
    headerName: (p.attest && p.attest.header) || 'X-SA-Attest',
    powDifficulty: p.pow?.baseDifficulty ?? 12,
    maxPowDifficulty: p.pow?.maxDifficulty ?? 24,
    powEnabled: p.pow?.enabled !== false,
    challengeStatus: p.challenge?.status ?? 428,
    attestMaxBytes: p.attest?.maxBytes ?? 2048,
    bindUserAgent: t.bind?.ua === true,
    bindIpPrefix: t.bind?.ipPrefix === true,
    bindEdgeFingerprint: cfg.server?.edgeFingerprint?.enabled === true,
    rateLimitEnabled: rl.enabled !== false,
    risk: p.risk || undefined,
    response: p.response || undefined,
    requireRuntimeProof: cfg.defense?.enabled !== false && aa.enabled !== false && aa.requireRuntimeProof !== false,
    maxAttestAgeMs: aa.maxAttestAgeMs ?? 90000,
    bindFingerprint: !!(t.bind && t.bind.fingerprint) && !!fpEnabled,
    fingerprintHeader: (p.fingerprintHeader && p.fingerprintHeader.name) || 'X-SA-Fp',
    tokenLimit: rl.perTokenPerMinute ?? 120,
    ipLimit: rl.perIpPerMinute ?? 240
  }, opts));
}

module.exports = {
  generateKeys, signToken, verifyToken, computeServerScore, riskLevel,
  solvePow, verifyPow, createGuard, createGuardFromConfig, decodeAttest, decodeAttestFull, leadingZeros, countLeadingZeroBits
};
