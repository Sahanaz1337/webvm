'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pack } = require('..');
const { inactiveOptions, resolveProjectConfig } = require('../src/config/resolve');

function page(t, config, console) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm-diagnostics-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const input = path.join(root, 'dist'), output = path.join(root, 'out');
  fs.mkdirSync(input);
  fs.writeFileSync(path.join(input, 'math.js'), [
    'globalThis.total = function total(price, qty) { return price * qty; };',
    'globalThis.read = function read(line) { return line.amount; };'
  ].join('\n'));
  const result = pack({ input, output, config });
  const context = vm.createContext({ TextEncoder, TextDecoder, atob, btoa, console });
  for (const file of ['sah-runtime.js', 'math.js']) {
    vm.runInContext(fs.readFileSync(path.join(output, file), 'utf8'), context, { timeout: 5000 });
  }
  return { context, guard: context.__sahDefense, diagnostics: result.diagnostics };
}

test('max reports a diagnostic without changing return values, object identity or exceptions', t => {
  const warnings = [];
  const { context, guard } = page(t, { strength: 'max' }, { warn(...args) { warnings.push(args); } });
  const token = {}, failure = new Error('fixture');
  assert.equal(guard.snapshot().response, 'report');
  assert.equal(context.total(12, 3), 36);
  guard.trip('sample', 'decoy', 'local detail');
  guard.trip('sample2', 'deny', 'other detail');
  assert.equal(guard.snapshot().hits.sample, true);
  assert.equal(guard.snapshot().hits.sample2, true);
  assert.equal(guard.snapshot().decoy, false);
  assert.equal(context.total(12, 3), 36);
  assert.equal(context.read({ amount: token }), token);
  assert.throws(() => context.read({ get amount() { throw failure; } }), error => error === failure);
  assert.deepEqual(warnings, []);
});

test('warn logs only category names once and tolerates a broken console', t => {
  const events = [];
  const { context, guard } = page(t, { strength: 'max', overrides: { 'defense.response': 'warn' } }, {
    warn(...args) { events.push(args); throw new Error('console unavailable'); }
  });
  for (const name of ['sample', 'sample', 'sample2']) guard.trip(name, 'report', 'private details');
  assert.deepEqual(events, [['[WebVM]', 'sample'], ['[WebVM]', 'sample2']]);
  assert.equal(context.total(3, 7), 21);
  assert.equal(guard.snapshot().response, 'warn');
});

test('old global policies emit a migration diagnostic and never replace business results', t => {
  for (const response of ['deny', 'decoy', 'disrupt']) {
    const { context, guard, diagnostics } = page(t, { strength: 'max', defense: { response } });
    assert.deepEqual(diagnostics.map(d => [d.path, d.code]), [['defense.response', 'alias']]);
    assert.equal(guard.snapshot().response, 'report');
    guard.trip('sample', 'deny');
    assert.equal(context.total(-0, 1), -0);
  }
});

test('the resolved profile identifies which per-check responses are inactive', () => {
  const gates = cfg => inactiveOptions(resolveProjectConfig(cfg).resolved);
  const key = 'defense.vmSelfDefense.stackValidation.mode';
  assert.equal(gates({ strength: 'max' })[key], 'defense.response');
  assert.equal(gates({ strength: 'max', overrides: { 'defense.response': 'warn' } })[key], 'defense.response');
  assert.equal(gates({ strength: 'standard' })[key], undefined);
  assert.equal(gates({ strength: 'off' })['defense.response'], 'defense.enabled');
});
