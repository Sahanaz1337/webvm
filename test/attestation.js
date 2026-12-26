'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createGuard, createGuardFromConfig, verifyToken } = require('../src/server/attest');

const request = { method: 'GET', path: '/reports', scope: 'fixture-session' };

function signal(t = Date.now(), b = {}) {
  return Buffer.from(JSON.stringify({ t, b, r: 'fixture-telemetry', fph: 'fixture-fp' })).toString('base64url');
}

function issue(guard, header, overrides) {
  return guard.issueRuntimeTicket({ ...request, attestHeader: header, ...overrides });
}

function apply(guard, header, ticket, overrides) {
  const headers = { 'x-sa-attest': header, 'x-sa-ticket': ticket, 'x-sa-fp': 'fixture-fp' };
  return guard.handle({ ...request, headers, ...overrides });
}

function denied(response, error) {
  assert.equal(response.status, 403);
  assert.equal(response.decision, 'deny');
  assert.equal(response.body.error, error);
  assert.equal(response.headers['set-cookie'], undefined);
}

test('strict admission requires a trusted one-use server ticket in addition to telemetry', () => {
  const guard = createGuard({ requireRuntimeProof: true });
  const header = signal();
  denied(guard.handle({ ...request, headers: {} }), 'runtime_ticket_required');
  denied(apply(guard, header), 'runtime_ticket_required');
  const ticket = issue(guard, header);
  const response = apply(guard, header, ticket);
  assert.equal(response.decision, 'issued');
  assert.equal(response.status, 200);
  denied(apply(guard, header, ticket), 'runtime_ticket_required');
  const headers = { cookie: response.headers['set-cookie'].split(';')[0] };
  assert.equal(guard.handle({ ...request, headers }).decision, 'allow');
  denied(guard.handle({ ...request, headers, scope: 'another-session' }), 'runtime_scope_required');
});

test('ticket ties issuance to the approved method, path, session scope and exact telemetry', () => {
  const guard = createGuard({ requireRuntimeProof: true });
  const header = signal();
  for (const field of ['method', 'path', 'scope', 'attestHeader']) {
    assert.throws(() => issue(guard, header, { [field]: '' }), TypeError);
  }
  for (const change of [{ method: 'POST' }, { path: '/other' }, { scope: 'another-session' }]) {
    denied(apply(guard, header, issue(guard, header), change), 'runtime_ticket_required');
  }
  const otherHeader = signal(Date.now(), { plugins: 1 });
  denied(apply(guard, otherHeader, issue(guard, header)), 'runtime_ticket_required');
});

test('guard-local ticket capacity is bounded and expired entries release capacity', () => {
  const now = Date.now;
  let clock = now();
  Date.now = () => clock;
  try {
    const guard = createGuard({
      requireRuntimeProof: true, runtimeTicketLimit: 1, maxAttestAgeMs: 90000
    });
    const header = signal();
    const ticket = issue(guard, header);
    assert.throws(() => issue(guard, header), /capacity/);
    clock += 60000;
    denied(apply(guard, header, ticket), 'runtime_ticket_required');
    issue(guard, header);
    clock += 60000;
    assert.ok(issue(guard, signal()));
    assert.throws(() => issue(guard, header), TypeError);
  } finally {
    Date.now = now;
  }
});

test('ticket state stays local even when guards share signing keys', () => {
  const first = createGuard({ requireRuntimeProof: true });
  const second = createGuard({ requireRuntimeProof: true, keys: first.keys });
  const header = signal();
  const ticket = issue(first, header);
  denied(apply(second, header, ticket), 'runtime_ticket_required');
  assert.equal(apply(first, header, ticket).decision, 'issued');
});

test('explicit compatibility mode treats the signal as telemetry only', () => {
  const guard = createGuardFromConfig({}, { requireRuntimeProof: false, requireRuntimeSignal: true });
  assert.equal(guard.issueRuntimeTicket, undefined);
  denied(apply(guard, signal(Date.now() - 180000)), 'runtime_proof_required');
  const sample = apply(guard, signal());
  assert.equal(sample.decision, 'issued');
  const claims = verifyToken(guard.publicKey, sample.token);
  assert.equal(claims.runtimeScope, undefined);
  const strict = createGuard({ keys: guard.keys, requireRuntimeProof: true });
  const headers = { cookie: sample.headers['set-cookie'].split(';')[0] };
  denied(strict.handle({ ...request, headers }), 'runtime_scope_required');
});

test('strict mode keeps high risk requests out of the legacy challenge flow', () => {
  const guard = createGuardFromConfig({ defense: { virtualDebug: { antiLLM: { requireRuntimeProof: true } } } });
  const header = signal(Date.now(), { webdriver: 1, headlessUA: 1, cdp: 1 });
  denied(apply(guard, header, issue(guard, header)), 'forbidden');
});

test('invalid ticket limits and timing windows cannot silently disable checks', () => {
  for (const value of [0, -1, 1.5, Number.NaN]) {
    assert.throws(() => createGuard({ requireRuntimeProof: true, runtimeTicketLimit: value }), RangeError);
    assert.throws(() => createGuard({ requireRuntimeProof: true, maxAttestAgeMs: value }), RangeError);
  }
});

test('a disabled defense layer takes precedence over nested defaults', () => {
  const config = { defense: { enabled: false, virtualDebug: { antiLLM: { requireRuntimeProof: true } } } };
  const guard = createGuardFromConfig(config);
  assert.equal(guard.issueRuntimeTicket, undefined);
  assert.equal(guard.handle({ headers: {} }).decision, 'anonymous');
});
