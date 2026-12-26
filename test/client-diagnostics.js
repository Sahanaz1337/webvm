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

test('report mode records diagnostics without changing return values, object identity or exceptions', t => {
  const warnings = [];
  const { context, guard } = page(t, { strength: 'max', overrides: { 'defense.response': 'report' } }, {
    warn(...args) { warnings.push(args); }
  });
  const token = {}, failure = new Error('fixture');
  assert.equal(guard.snapshot().response, 'report');
  assert.equal(context.total(12, 3), 36);
  guard.trip('sample', 'decoy', 'local detail');
  guard.trip('sample2', 'deny', 'other detail');
  assert.equal(guard.snapshot().hits.sample, true);
  assert.equal(guard.snapshot().hits.sample2, true);
  assert.equal(guard.snapshot().decoy, false);
  assert.equal(guard.snapshot().disrupted, false);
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

test('max enables global decoy response with decoy bytecode execution and workflow disruption', t => {
  const { context, guard, diagnostics } = page(t, { strength: 'max' });
  assert.deepEqual(diagnostics, []);
  const snap0 = guard.snapshot();
  assert.equal(snap0.response, 'decoy');
  assert.equal(snap0.workflowDisruption.enabled, true);
  assert.equal(snap0.workflowDisruption.mode, 'disrupt');
  // Normal calls remain exact and run zero decoy instructions.
  assert.equal(context.total(12, 3), 36);
  assert.equal(context.__sah.executionStats().decoyExecutions, 0);
  // Per-check 'report' stays non-disruptive even under global 'decoy'.
  guard.trip('stackFrame', 'report', 'benign-file');
  assert.equal(guard.snapshot().decoy, false);
  assert.equal(context.total(12, 3), 36);
  // Active trigger with default mode adopts global 'decoy' + 'disrupt' workflow.
  guard.trip('vmIntegrity');
  const snap1 = guard.snapshot();
  assert.equal(snap1.decoy, true);
  assert.equal(snap1.disrupted, true);
  const fake1 = context.total(12, 3);
  const fake2 = context.total(12, 3);
  assert.notEqual(fake1, 36);
  assert.notEqual(fake2, 36);
  assert.notEqual(fake1, fake2);
  const stats = context.__sah.executionStats();
  assert.equal(stats.decoyExecutions, 2);
  assert.ok(stats.decoySteps > 20, 'decoy bytecode region actually executed');
  assert.equal(guard.snapshot().decoyExecutions, 2);
  assert.equal(guard.snapshot().workflowDisruption.disruptedCalls, 2);
});

test('global decoy with workflowDisruption.mode=decoy returns session-stable decoy results', t => {
  const { context, guard } = page(t, {
    strength: 'max',
    overrides: { 'defense.response': 'decoy', 'defense.vmSelfDefense.workflowDisruption.mode': 'decoy' }
  });
  assert.equal(context.total(4, 5), 20);
  guard.trip('antiLLM');
  const d1 = context.total(4, 5);
  const d2 = context.total(4, 5);
  assert.notEqual(d1, 20);
  assert.equal(d1, d2);
  assert.equal(guard.snapshot().disrupted, false);
  assert.equal(guard.snapshot().workflowDisruption.decoyRuns, 2);
  assert.ok(context.__sah.executionStats().decoySteps > 0);
});

test('global deny response throws on active triggers and keeps denying subsequent calls', t => {
  const { context, guard } = page(t, {
    strength: 'max',
    overrides: { 'defense.response': 'deny' }
  });
  assert.equal(context.total(2, 9), 18);
  assert.throws(() => guard.trip('fnHook'), /SAH: protected runtime/);
  assert.equal(guard.snapshot().denied, true);
  assert.throws(() => context.total(2, 9), /SAH: protected runtime/);
});

test('the resolved profile identifies which per-check and disruption options are inactive', () => {
  const gates = cfg => inactiveOptions(resolveProjectConfig(cfg).resolved);
  const key = 'defense.vmSelfDefense.stackValidation.mode';
  const wfMode = 'defense.vmSelfDefense.workflowDisruption.mode';
  const wfCycles = 'defense.vmSelfDefense.workflowDisruption.decoyCycles';
  // Active responses ('perCheck', 'decoy', 'disrupt', 'deny') keep per-check & disruption settings active.
  assert.equal(gates({ strength: 'max' })[key], undefined);
  assert.equal(gates({ strength: 'max' })[wfMode], undefined);
  assert.equal(gates({ strength: 'standard' })[key], undefined);
  // Global diagnostic-only modes deactivate per-check & disruption modes.
  assert.equal(gates({ strength: 'max', overrides: { 'defense.response': 'report' } })[key], 'defense.response');
  assert.equal(gates({ strength: 'max', overrides: { 'defense.response': 'warn' } })[key], 'defense.response');
  assert.equal(gates({ strength: 'max', overrides: { 'defense.response': 'report' } })[wfMode], 'defense.response');
  // Disabling workflowDisruption deactivates its mode and decoyCycles.
  const wfOff = gates({ strength: 'max', overrides: { 'defense.vmSelfDefense.workflowDisruption.enabled': false } });
  assert.equal(wfOff[wfMode], 'defense.vmSelfDefense.workflowDisruption.enabled');
  assert.equal(wfOff[wfCycles], 'defense.vmSelfDefense.workflowDisruption.enabled');
  assert.equal(gates({ strength: 'off' })['defense.response'], 'defense.enabled');
});
