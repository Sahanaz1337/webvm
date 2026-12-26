'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resolveConfigObject, resolveProjectConfig, inactiveOptions } = require('../src/config/resolve');
const { createGuard, createGuardFromConfig, verifyToken } = require('../src/server/attest');

function sample(high = false) {
  const b = high ? { webdriver: 1, headlessUA: 1, cdp: 1 } : {};
  return Buffer.from(JSON.stringify({ t: Date.now(), b, r: 'test-client-signal', fph: 'fixture' })).toString('base64url');
}

function request(extra = {}) {
  return {
    method: 'GET', path: '/reports', scope: 'fixture-session', clientIp: '192.0.2.12',
    edgeFingerprint: 'fixture-edge', headers: { 'user-agent': 'fixture-app' }, ...extra
  };
}

function issue(guard, req, value = sample()) {
  const ticket = guard.issueRuntimeTicket({ ...req, attestHeader: value });
  const headers = { ...req.headers, 'x-sa-attest': value, 'x-sa-fp': 'fixture', 'x-sa-ticket': ticket };
  return { ...req, headers };
}

function cookieRequest(result, req) {
  assert.equal(result.decision, 'issued');
  return { ...req, headers: { ...req.headers, cookie: result.headers['set-cookie'].split(';')[0] } };
}

function configured(overrides, strength = 'max') {
  return createGuardFromConfig(resolveConfigObject({ strength, overrides }));
}

function checkDenied(result, error) {
  assert.equal(result.status, 403);
  assert.equal(result.body.error, error);
  assert.equal(result.headers['set-cookie'], undefined);
}

test('max enforces host subnet and edge binding on tickets and sessions', () => {
  const guard = configured({});
  const req = request();
  for (const field of ['clientIp', 'edgeFingerprint']) {
    const missing = { ...req, [field]: undefined };
    assert.throws(() => issue(guard, missing), /context/);
    checkDenied(guard.handle(missing), 'request_context_required');
  }
  for (const patch of [{ clientIp: '198.51.100.12' }, { edgeFingerprint: 'other' }]) {
    checkDenied(guard.handle({ ...issue(guard, req), ...patch }), 'runtime_ticket_required');
  }
  const approved = guard.handle({ ...issue(guard, req), clientIp: '192.0.2.254' });
  const follow = cookieRequest(approved, req);
  const claims = verifyToken(guard.publicKey, approved.token);
  assert.equal(typeof claims.context, 'string');
  assert.ok(!JSON.stringify(claims).includes(req.edgeFingerprint));
  assert.ok(!JSON.stringify(claims).includes(req.clientIp));
  assert.equal(guard.handle({ ...follow, clientIp: '::ffff:192.0.2.1' }).decision, 'allow');
  checkDenied(guard.handle({ ...follow, clientIp: '192.0.3.12' }), 'request_context_mismatch');
  checkDenied(guard.handle({ ...follow, edgeFingerprint: 'other' }), 'request_context_mismatch');
});

test('IP binding is independent of edge binding and accepts equivalent IPv6 prefixes', () => {
  const guard = configured({ 'server.edgeFingerprint.enabled': false });
  const req = request({ edgeFingerprint: undefined, clientIp: '2001:db8:0:1::2' });
  const follow = cookieRequest(guard.handle(issue(guard, req)), req);
  assert.equal(guard.handle({ ...follow, clientIp: '2001:db8:0:1:aaaa::7' }).decision, 'allow');
  checkDenied(guard.handle({ ...follow, clientIp: '2001:db8:0:2::2' }), 'request_context_mismatch');
  const edge = configured({ 'protocol.token.bind.ipPrefix': false });
  const edgeReq = request({ clientIp: undefined });
  const cookie = cookieRequest(edge.handle(issue(edge, edgeReq)), edgeReq);
  checkDenied(edge.handle({ ...cookie, edgeFingerprint: 'changed' }), 'request_context_mismatch');
});

test('an explicit User-Agent binding is checked at issuance and on cookie use', () => {
  const guard = configured({ 'protocol.token.bind.ua': true }, 'standard');
  const req = request();
  assert.throws(() => issue(guard, { ...req, headers: {} }), /context/);
  const follow = cookieRequest(guard.handle(issue(guard, req)), req);
  assert.equal(guard.handle(follow).decision, 'allow');
  checkDenied(guard.handle({ ...follow, headers: { ...follow.headers, 'user-agent': 'new' } }), 'request_context_mismatch');
  const standard = configured({}, 'standard');
  const noHost = request({ clientIp: undefined, edgeFingerprint: undefined, headers: {} });
  assert.equal(standard.handle(issue(standard, noHost)).decision, 'issued');
});

test('attest.maxBytes checks the header before ticket creation and request decoding', () => {
  const req = request();
  const value = sample();
  const bytes = Buffer.byteLength(value);
  const guard = configured({ 'protocol.attest.maxBytes': bytes });
  assert.equal(guard.handle(issue(guard, req, value)).decision, 'issued');
  const smaller = configured({ 'protocol.attest.maxBytes': bytes - 1 });
  assert.throws(() => issue(smaller, req, value), /byte limit/);
  const result = smaller.handle({ ...req, headers: { 'x-sa-attest': value } });
  assert.equal(result.status, 431);
  assert.equal(result.headers['set-cookie'], undefined);
  const utf = createGuard({ attestMaxBytes: 2 });
  assert.equal(utf.handle({ headers: { 'x-sa-attest': '测' } }).status, 431);
});

test('maxDifficulty bounds are applied after defaults, presets and explicit overrides', () => {
  const expected = { off: 24, basic: 20, standard: 24, strong: 26, max: 28 };
  for (const [strength, limit] of Object.entries(expected)) {
    const cfg = resolveConfigObject({ strength });
    assert.equal(cfg.protocol.pow.maxDifficulty, limit);
    assert.doesNotThrow(() => configured({ 'protocol.pow.baseDifficulty': limit }, strength));
    assert.throws(() => configured({ 'protocol.pow.baseDifficulty': limit + 1 }, strength), /maxDifficulty/);
  }
  assert.throws(() => createGuard({ powDifficulty: 23, maxPowDifficulty: 22 }), RangeError);
  assert.throws(() => configured({ 'protocol.pow.maxDifficulty': 21 }), /maxDifficulty/);
  const cfg = resolveConfigObject({ strength: 'max' });
  assert.equal(inactiveOptions(cfg)['protocol.pow.maxDifficulty'], 'defense.virtualDebug.antiLLM.requireRuntimeProof');
  checkDenied(createGuardFromConfig(cfg).handle(request()), 'runtime_ticket_required');
});

test('challenge status and enable switch affect the compatibility path only', () => {
  const high = request({ headers: { 'x-sa-attest': sample(true), 'x-sa-fp': 'fixture' } });
  const settings = {
    'defense.virtualDebug.antiLLM.requireRuntimeProof': false,
    'protocol.challenge.status': 429, 'protocol.pow.baseDifficulty': 12, 'protocol.pow.maxDifficulty': 12
  };
  const challenge = configured(settings).handle(high);
  assert.equal(challenge.decision, 'challenge');
  assert.equal(challenge.status, 429);
  assert.equal(challenge.body.difficulty, 12);
  assert.equal(challenge.headers['set-cookie'], undefined);
  const strict = configured({ 'protocol.challenge.status': 429 });
  checkDenied(strict.handle(issue(strict, request(), sample(true))), 'forbidden');
  const disabled = { ...settings, 'protocol.pow.enabled': false };
  checkDenied(configured(disabled).handle(high), 'forbidden');
  assert.equal(inactiveOptions(resolveConfigObject({ strength: 'max', overrides: disabled }))['protocol.challenge.status'], 'protocol.pow.enabled');
});

test('rate limits can be controlled independently and count per trusted address or session', () => {
  const limits = { 'server.rateLimit.perIpPerMinute': 1, 'server.rateLimit.perTokenPerMinute': 1 };
  const req = request();
  const guard = configured(limits);
  const follow = cookieRequest(guard.handle(issue(guard, req)), req);
  assert.equal(guard.handle(follow).status, 429);
  assert.equal(guard.handle({ ...follow, clientIp: '192.0.2.13' }).decision, 'allow');
  assert.equal(guard.handle({ ...follow, clientIp: '192.0.2.14' }).status, 429);
  const opts = { ...limits, 'server.rateLimit.enabled': false };
  const unlimited = configured(opts);
  const next = cookieRequest(unlimited.handle(issue(unlimited, req)), req);
  for (let i = 0; i < 3; i++) assert.equal(unlimited.handle(next).decision, 'allow');
  assert.equal(inactiveOptions(resolveConfigObject({ overrides: opts }))['server.rateLimit.perIpPerMinute'], 'server.rateLimit.enabled');
});

test('all eight restored fields are validated, round trip and never emit ignored diagnostics', () => {
  const overrides = {
    'protocol.token.bind.ipPrefix': false, 'protocol.token.bind.ua': true,
    'protocol.attest.maxBytes': 1024, 'protocol.pow.enabled': true, 'protocol.pow.maxDifficulty': 23,
    'protocol.challenge.status': 429, 'server.rateLimit.enabled': true, 'server.edgeFingerprint.enabled': false
  };
  const result = resolveProjectConfig({ strength: 'max', overrides });
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(result.resolved.overrides, overrides);
  assert.deepEqual(resolveProjectConfig(result.resolved), result);
  for (const [path, value] of Object.entries(overrides)) {
    const actual = path.split('.').reduce((o, k) => o[k], result.resolved);
    assert.equal(actual, value);
    assert.throws(() => resolveConfigObject({ overrides: { [path]: typeof value === 'boolean' ? 1 : 1.5 } }));
  }
  for (const [key, value] of [['protocol.attest.maxBytes', 0], ['protocol.challenge.status', 200], ['protocol.pow.maxDifficulty', 33]]) {
    assert.throws(() => resolveConfigObject({ overrides: { [key]: value } }), /out of range/);
  }
});

test('per-address counters normalize equivalent IPs and reset at exactly one minute', () => {
  const saved = Date.now;
  let clock = saved();
  Date.now = () => clock;
  try {
    const guard = createGuard({ ipLimit: 1 });
    const status = clientIp => guard.handle({ clientIp, headers: {} }).status;
    assert.equal(status('192.0.2.12'), 200);
    assert.equal(status('::ffff:c000:20c'), 429);
    assert.equal(status('192.0.2.13'), 200);
    assert.equal(status('2001:db8::1'), 200);
    assert.equal(status('2001:DB8:0000:0:0:0:0:0001'), 429);
    assert.equal(status('2001:db8::2'), 200);
    clock += 59999;
    assert.equal(status('192.0.2.12'), 429);
    clock++;
    assert.equal(status('::ffff:192.0.2.12'), 200);
    assert.equal(status('2001:db8::1'), 200);
  } finally {
    Date.now = saved;
  }
});

test('direct profile and overrides use the CLI resolver without mutating the project', () => {
  const project = { strength: 'max' };
  const req = request();
  const noHost = request({ clientIp: undefined, edgeFingerprint: undefined });
  const guard = createGuardFromConfig(project);
  assert.throws(() => issue(guard, noHost), /context/);
  const approved = guard.handle(issue(guard, req));
  assert.equal(approved.decision, 'issued');
  assert.deepEqual(project, { strength: 'max' });
  assert.throws(() => createGuardFromConfig({ strength: 'invalid' }), /strength/);
  assert.throws(() => createGuardFromConfig({
    ...project, overrides: { 'protocol.pow.maxDifficulty': 20 }
  }), /maxDifficulty/);
  const overrides = { 'protocol.token.bind.ipPrefix': false, 'server.edgeFingerprint.enabled': false };
  for (const cfg of [{ ...project, overrides }, resolveConfigObject({ ...project, overrides })]) {
    const customized = createGuardFromConfig(cfg);
    assert.equal(customized.handle(issue(customized, noHost)).decision, 'issued');
  }
  const strong = createGuardFromConfig({ strength: 'strong' });
  const noEdge = request({ edgeFingerprint: undefined });
  assert.throws(() => issue(strong, noHost), /context/);
  assert.equal(strong.handle(issue(strong, noEdge)).decision, 'issued');
  assert.equal(createGuardFromConfig({ overrides: { 'protocol.token.bind.ua': true } })
    .handle({ headers: {} }).body.error, 'request_context_required');
});
