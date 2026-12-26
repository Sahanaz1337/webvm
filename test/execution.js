'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pack } = require('..');
const fixtures = require('./language-fixtures');

function build(t, overrides = {}, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm-execution-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = path.join(root, 'dist');
  const output = path.join(root, 'out');
  fs.mkdirSync(input);
  const sources = {
    ...Object.fromEntries(fixtures.filter(f =>
      ['invoice', 'mutable-closure', 'async', 'exception'].includes(f.name)
    ).map(f => [f.name, f.source])),
    ...extra
  };
  for (const [name, source] of Object.entries(sources)) {
    fs.writeFileSync(path.join(input, name + '.js'), 'globalThis.subject = ' + source + ';');
  }
  const result = pack({ input, output, config: { strength: 'max', overrides }, strict: true });
  assert.equal(result.coverage.fallback, 0);
  const realm = vm.createContext({ TextEncoder, TextDecoder, atob, btoa });
  const run = file => vm.runInContext(fs.readFileSync(path.join(output, file), 'utf8'), realm, { timeout: 5000 });
  run('sah-runtime.js');
  const subjects = {};
  for (const name of Object.keys(sources)) {
    run(name + '.js');
    subjects[name] = realm.subject;
  }
  const stats = () => structuredClone(realm.__sah.executionStats());
  return { ...subjects, stats, coverage: result.coverage };
}

test('max uses eight independent synchronous instances and fuses real instruction pairs', t => {
  const { invoice, stats } = build(t);
  const before = stats();
  assert.equal(before.enginePoolSize, 8);
  assert.equal(before.superOps, true);
  assert.equal(before.fusedPairs, 0);
  for (let i = 0; i < 16; i++) {
    assert.equal(invoice({ price: 20, qty: i, discount: 2 }), 20 * i - 2);
  }
  const after = stats();
  assert.deepEqual(after.calls, Array(8).fill(2));
  assert.equal(after.busy, 0);
  assert.deepEqual(after.engines.map(e => e.id), [0, 1, 2, 3, 4, 5, 6, 7]);
  for (const e of after.engines) {
    assert.equal(e.decodedPrograms, 1);
    assert.equal(e.cacheHits, 1);
    assert.equal(e.calls, 2);
    assert.ok(e.instructions > 0);
  }
  after.engines[0].fused.fill(-1);
  assert.ok(stats().engines[0].fused.every(n => n >= 0));
  assert.equal(after.overflow, 0);
  assert.equal(Object.values(after.nested)[0].name, 'invoice');
  assert.ok(after.fusedPairs > 0);
  const single = build(t, { 'vm.nested.enabled': false });
  for (let i = 0; i < 16; i++) assert.equal(single.invoice({ price: 20, qty: i, discount: 2 }), 20 * i - 2);
  assert.equal(single.stats().fusedPairs, 48);
  after.calls[0] = 12345;
  assert.equal(stats().calls[0], 2);
  t.diagnostic(JSON.stringify(stats()));
});

test('a reentrant getter can exceed capacity and throw without changing a live invocation', t => {
  const { invoice, stats } = build(t, { 'vm.isa.enginePoolSize': 2 });
  const marker = new Error('fixture');
  const nested = {
    get price() {
      assert.equal(stats().busy, 2);
      assert.throws(() => invoice({ get price() { throw marker; } }), error => error === marker);
      assert.equal(stats().busy, 2);
      return 11;
    },
    qty: 3, discount: 5
  };
  assert.equal(invoice({ get price() { return invoice(nested); }, qty: 2, discount: 4 }), 52);
  assert.deepEqual(stats().calls, [1, 1]);
  assert.equal(stats().overflow, 1);
  assert.equal(stats().busy, 0);
  assert.throws(() => invoice(null), { name: 'TypeError' });
  assert.equal(stats().busy, 0);
  assert.equal(invoice({ price: 4, qty: 5, discount: 1 }), 19);
});

test('a pool of one keeps captured values distinct across reuse, failures and suspended work', async t => {
  const { 'mutable-closure': account, async: quote, exception: validate, stats, sequence } =
    build(t, { 'vm.isa.enginePoolSize': 1 }, {
      sequence: 'function* sequence(n) { yield n; return n + 2; }'
    });
  const first = account(1), second = account(101);
  let release;
  const pending = quote(new Promise(resolve => { release = resolve; }));
  const iter = sequence(7);
  assert.equal(iter.next().value, 7);
  assert.equal(stats().busy, 0);
  assert.throws(() => validate(-1), { name: 'RangeError' });
  assert.equal(first(2), 3);
  assert.equal(second(5), 106);
  assert.equal(await quote(10), 14);
  release(4);
  assert.equal(await pending, 8);
  assert.equal(iter.next().value, 9);
  assert.equal(first(3), 6);
  assert.equal(second(2), 108);
  assert.equal(stats().busy, 0);
  assert.equal(stats().overflow, 0);
  assert.deepEqual(stats().calls, [7]);
});

test('fusion on and off agree on side effects, throws, return values and exception routing', t => {
  for (const enabled of [true, false]) {
    const { invoice, read, stats, same, pair, plus } = build(t, {
      'vm.isa.superOps': enabled,
      'vm.nested.enabled': false
    }, {
      read: 'function read(obj) { try { return obj.value; } catch (e) { return e; } }',
      same: 'function same(a) { return a; }',
      pair: 'function pair(a,b) { return a+b+1; }',
      plus: 'function plus(a) { return a+1; }'
    });
    const trace = [];
    const line = {
      get price() { trace.push('price'); return 7; },
      get qty() { trace.push('qty'); return 5; },
      get discount() { trace.push('discount'); return 4; }
    };
    assert.equal(invoice(line), 31);
    assert.deepEqual(trace, ['price', 'qty', 'discount']);
    assert.equal(stats().fusedPairs, enabled ? 3 : 0);
    const sentinel = { kind: 'failed' };
    assert.equal(read({ get value() { throw sentinel; } }), sentinel);
    assert.equal(read(null).name, 'TypeError');
    assert.equal(read({ value: -0 }), -0);
    assert.equal(same(sentinel), sentinel);
    assert.equal(pair('5', 4), '541');
    assert.equal(pair(1, 4), 6);
    assert.equal(plus(4), 5);
    assert.equal(plus('5'), '51');
    assert.equal(stats().superOps, enabled);
    const totals = stats().engines.reduce((sum, engine) =>
      sum.map((count, i) => count + engine.fused[i]), [0, 0, 0, 0]);
    assert.equal(totals.reduce((a, b) => a + b, 0), stats().fusedPairs);
    if (enabled) assert.ok(totals.every(n => n > 0));
    else assert.deepEqual(totals, [0, 0, 0, 0]);
  }
});

test('native async resumption preserves nested await, catch, rethrow and neighboring bindings', async t => {
  const { resume } = build(t, {}, {
    resume: 'async function resume(p, _iterator) { try { const _step = await p; return await _step(_iterator); } catch (e) { throw e; } }'
  });
  const problem = new Error('test rejection');
  assert.equal(await resume(v => v + 1, 8), 9);
  await assert.rejects(resume(Promise.reject(problem)), e => e === problem);
  await assert.rejects(resume(() => Promise.reject(problem)), e => e === problem);
  await assert.rejects(resume(() => { throw problem; }), e => e === problem);
});

for (const nested of [false, true]) {
  test('numeric updates use one ToNumeric conversion, nested=' + nested, t => {
    const sources = {
      afterInc: 'function afterInc(n) { return n++; }',
      beforeInc: 'function beforeInc(n) { return ++n; }',
      afterDec: 'function afterDec(n) { return n--; }',
      beforeDec: 'function beforeDec(n) { return --n; }',
      stored: 'function stored(n) { n++; return n; }',
      counter: 'function counter(n) { return function bump() { return n++; }; }'
    };
    const built = build(t, { 'vm.nested.enabled': nested }, sources);
    const { counter, ...updates } = sources;
    for (const [name, source] of Object.entries(updates)) {
      const decision = built.coverage.functions.find(f => f.file === name + '.js');
      assert.equal(decision.status, nested ? 'nested' : 'single', name);
      const original = vm.runInNewContext('(' + source + ')');
      for (const n of [0, -0, 1.5, NaN, Infinity, '7', undefined, null, true, 4n, 2n ** 100n]) {
        assert.equal(built[name](n), original(n), name + ' ' + String(n));
      }
      const hints = [];
      const boxed = { [Symbol.toPrimitive](hint) { hints.push(hint); return 4n; } };
      assert.equal(built[name](boxed), original(4n));
      assert.deepEqual(hints, ['number']);
      assert.throws(() => built[name](Symbol()), { name: 'TypeError' });
      const reason = new Error('conversion');
      assert.throws(() => built[name]({ valueOf() { throw reason; } }), error => error === reason);
    }
    for (const n of ['7', 4n]) {
      const expected = vm.runInNewContext('(' + counter + ')')(n);
      const actual = built.counter(n);
      assert.deepEqual([actual(), actual(), actual()], [expected(), expected(), expected()]);
    }
    assert.equal(built.stats().busy, 0);
  });
}

test('suspended calls reuse programs while each invocation owns its state', async t => {
  const { async: quote, sequence, stats } = build(t, { 'defense.enabled': false }, {
    sequence: 'function* sequence(n) { const extra = yield n; return n + extra; }'
  });
  const completions = [];
  const pending = Array.from({ length: 256 }, () =>
    quote(new Promise(resolve => completions.push(resolve))));
  const first = stats();
  assert.deepEqual(first.suspended, { decodedPrograms: 1, cacheHits: 255 });
  assert.equal(first.busy, 0);
  first.suspended.cacheHits = -1;

  const sequences = Array.from({ length: 256 }, (_, i) => sequence(i));
  for (const [i, it] of sequences.entries()) assert.equal(it.next().value, i);
  assert.deepEqual(stats().suspended, { decodedPrograms: 2, cacheHits: 510 });
  for (let i = sequences.length - 1; i >= 0; i--) {
    const step = sequences[i].next(i * 2);
    assert.equal(step.done, true);
    assert.equal(step.value, i * 3);
    completions[i](i);
  }
  assert.deepEqual(await Promise.all(pending), pending.map((_, i) => i + 4));
  const reason = new Error('rejection');
  await assert.rejects(quote(Promise.reject(reason)), error => error === reason);
  assert.equal(await quote(11), 15);
  assert.deepEqual(stats().suspended, { decodedPrograms: 2, cacheHits: 512 });
  assert.equal(stats().busy, 0);
});
