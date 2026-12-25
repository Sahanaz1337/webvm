'use strict';
/**
 * Reference server for Sahanaz WebVM low-request anti-crawl attestation (Node).
 * Stateless token verification (Ed25519). Server recomputes risk score from client bits.
 */
const crypto = require('crypto');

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
    if (!obj || typeof obj.b !== 'object') return null;
    return obj;
  } catch (e) { return null; }
}

function decodeAttest(header) {
  const obj = decodeAttestFull(header);
  return obj ? obj.b : null;
}

// PoW: nonce = ts.rand.mac; mac = HMAC_SHA256(hmacKey, ts.rand).slice(0,32).
// solution valid when sha256(nonce + ':' + solution) has >= difficulty leading zero bits.
function makeNonce(hmacKey, difficulty) {
  const body = Date.now() + '.' + crypto.randomBytes(8).toString('hex');
  const mac = crypto.createHmac('sha256', hmacKey).update(body).digest('hex').slice(0, 32);
  return body + '.' + mac + '.' + difficulty;
}

function verifyPow(hmacKey, nonce, solution, difficulty) {
  if (!nonce || !solution) return false;
  const parts = String(nonce).split('.');
  if (parts.length !== 4) return false;
  const [ts, rnd, mac] = parts;
  const expect = crypto.createHmac('sha256', hmacKey).update(ts + '.' + rnd).digest('hex').slice(0, 32);
  if (expect !== mac) return false;
  const age = Date.now() - Number(ts);
  if (!(age >= -5000 && age < 120000)) return false;
  const hash = crypto.createHash('sha256').update(nonce + ':' + solution).digest();
  return countLeadingZeroBits(hash) >= difficulty;
}

function issueChallenge(hmacKey, difficulty) { return makeNonce(hmacKey, difficulty); }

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

function createGuard(opts = {}) {
  const keys = opts.keys || generateKeys();
  const privateKey = opts.privateKey || keys.privateKey;
  const publicKey = opts.publicKey || keys.publicKey;
  const hmacKey = opts.hmacKey || crypto.randomBytes(32).toString('hex');
  const weights = opts.weights || DEFAULT_WEIGHTS;
  const ttl = opts.ttlSeconds || 600;
  const riskThresholds = opts.risk || { low: 30, medium: 60, high: 80, critical: 95 };
  const responsePolicy = opts.response || { low: 'allow', medium: 'challenge', high: 'decoy', critical: 'deny' };
  const powDifficulty = opts.powDifficulty || 12;
  const cookieName = opts.cookieName || '__sa_t';
  const cookieSuffix = `; Path=/; HttpOnly; SameSite=${opts.sameSite || 'Lax'}${opts.secure === false ? '' : '; Secure'}; Max-Age=${ttl}`;
  const headerName = opts.headerName || 'X-SA-Attest';
  const requireRuntimeProof = !!opts.requireRuntimeProof;
  const maxAttestAgeMs = opts.maxAttestAgeMs || 90000;
  const bindFingerprint = !!opts.bindFingerprint;
  const fingerprintHeader = opts.fingerprintHeader || 'X-SA-Fp';
  const buckets = new Map();
  const usedJti = new Set();

  function checkRate(key, limitPerMin = 120) {
    const now = Date.now();
    let b = buckets.get(key);
    if (!b || now - b.start > 60000) { b = { start: now, count: 0 }; buckets.set(key, b); }
    b.count++;
    return b.count <= limitPerMin;
  }

  // Parse "mac.diff" style simple challenge token -> reconstruct nonce string for verify
  function issueTokenForClaims(claims) { return signToken(privateKey, claims, ttl); }

  /**
   * Pure request handler. Input: { method, path, headers, body }.
   * Returns { status, headers, body, decision }.
   */
  function handle(req) {
    const headers = req.headers || {};
    const ip = headers['x-forwarded-for'] || headers['x-real-ip'] || 'unknown';
    const cookies = parseCookies(headers.cookie || '');
    const token = cookies[cookieName];

    if (!checkRate('ip:' + ip, opts.ipLimit || 240)) {
      return { status: 429, headers: {}, body: { error: 'rate_limited' }, decision: 'deny' };
    }

    let claims = null;
    if (token) {
      try {
        claims = verifyToken(publicKey, token);
        if (!checkRate('tok:' + claims.sid, opts.tokenLimit || 120)) {
          return { status: 429, headers: {}, body: { error: 'rate_limited' }, decision: 'deny' };
        }
      } catch (e) { claims = null; }
    }

    if (claims) {
      const policy = responsePolicy[riskLevel(claims.risk, riskThresholds)] || 'allow';
      if (policy === 'decoy') return { status: 200, headers: {}, body: { decoy: true, data: opts.decoyData || null }, decision: 'decoy', claims };
      if (policy === 'deny') return { status: 403, headers: {}, body: { error: 'forbidden' }, decision: 'deny', claims };
      return { status: 200, headers: {}, body: { ok: true }, decision: policy, claims };
    }

    // No valid token: attest header present?
    const rawAttest = decodeAttestFull(headers[headerName] || headers[headerName.toLowerCase()]);
    if (rawAttest) {
      const attest = rawAttest.b;
      // Anti-LLM / anti-CDP: static-only analysis cannot produce a live runtime proof,
      // fresh browser timestamp and matching environment fingerprint header.
      if (requireRuntimeProof) {
        const age = Date.now() - Number(rawAttest.t);
        if (typeof rawAttest.r !== 'string' || rawAttest.r.length < 16 || !(age >= -maxAttestAgeMs && age <= maxAttestAgeMs)) {
          return { status: 403, headers: {}, body: { error: 'runtime_proof_required' }, decision: 'deny' };
        }
      }
      if (bindFingerprint) {
        const fp = headers[fingerprintHeader] || headers[fingerprintHeader.toLowerCase()];
        if (!rawAttest.fph || !fp || String(fp) !== String(rawAttest.fph)) {
          return { status: 403, headers: {}, body: { error: 'fingerprint_mismatch' }, decision: 'deny' };
        }
      }
      let score = computeServerScore(attest, weights); // server recomputes, ignores client score
      if (rawAttest.d) score = Math.max(score, riskThresholds.high); // client VM self-defense tripped
      const level = riskLevel(score, riskThresholds);
      if (level === 'high' || level === 'critical') {
        const ch = issueChallenge(hmacKey, powDifficulty);
        return {
          status: 428,
          headers: { 'x-sa-challenge': ch },
          body: { challenge: ch, difficulty: powDifficulty },
          decision: 'challenge',
          meta: { score }
        };
      }
      const tok = issueTokenForClaims({ sid: crypto.randomBytes(6).toString('hex'), risk: score, fph: String(score) });
      return {
        status: 200,
        headers: { 'set-cookie': `${cookieName}=${tok}${cookieSuffix}` },
        body: { ok: true, score },
        decision: 'issued',
        token: tok
      };
    }

    // PoW retry
    const chHeader = headers['x-sa-challenge'] || headers['X-SA-Challenge'];
    const powSol = headers['x-sa-pow'] || headers['X-SA-PoW'];
    if (chHeader && powSol) {
      const parts = String(chHeader).split('.');
      const diff = Number(parts[3] || powDifficulty);
      if (verifyPow(hmacKey, chHeader, String(powSol), diff)) {
        const tok = issueTokenForClaims({ sid: crypto.randomBytes(6).toString('hex'), risk: 0, pow: true });
        return { status: 200, headers: { 'set-cookie': `${cookieName}=${tok}${cookieSuffix}` }, body: { ok: true, powVerified: true }, decision: 'pow-ok', token: tok };
      }
      return { status: 403, headers: {}, body: { error: 'bad_pow' }, decision: 'deny' };
    }

    // Anonymous: allow with low trust (caller policy can tighten)
    return { status: 200, headers: {}, body: { ok: true, anonymous: true }, decision: 'anonymous' };
  }

  return { handle, keys, publicKey, privateKey, solvePow };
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
    powDifficulty: (p.pow && p.pow.baseDifficulty) || 12,
    risk: p.risk || undefined,
    response: p.response || undefined,
    requireRuntimeProof: aa.enabled !== false && aa.requireRuntimeProof !== false,
    maxAttestAgeMs: aa.maxAttestAgeMs || 90000,
    bindFingerprint: !!(t.bind && t.bind.fingerprint) && !!fpEnabled,
    fingerprintHeader: (p.fingerprintHeader && p.fingerprintHeader.name) || 'X-SA-Fp',
    tokenLimit: rl.perTokenPerMinute || 120,
    ipLimit: rl.perIpPerMinute || 240
  }, opts));
}

module.exports = {
  generateKeys, signToken, verifyToken, computeServerScore, riskLevel,
  solvePow, verifyPow, createGuard, createGuardFromConfig, decodeAttest, decodeAttestFull, leadingZeros, countLeadingZeroBits
};
