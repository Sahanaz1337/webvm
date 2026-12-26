'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pack } = require('..');

const source = [
  'function* relay(xs) { return yield* xs; }',
  'function* walk(xs) { for (const value of xs) yield value; }',
  'async function* prices(p) { try { const n = await p; const extra = yield n + 2; return n + extra; } catch (err) { yield err; } }',
  'async function* stream(xs) { return yield* xs; }',
  'async function* rows(xs) { for (const x of xs) yield await x; }',
  'function reader(n) { return async function* read(p) { const price = await p; yield price + n; return yield* [price]; }; }',
  'function keys(obj) { const result = []; for (const k in obj) result.push(k); return result; }',
  'function collect(xs) { const out = []; for (const value of xs) out.push(function read(){return value}); return out; }',
  'function shared(xs) { const out = []; for (var value of xs) out.push(function read(){return value}); return out; }',
  'function fields(xs) { const out = []; for (let {v} of xs) out.push(function read(){return v}); return out; }',
  'function first(xs) { for (const x of xs) return x; }',
  'function scan(xs, visit) { let n = 0; for (const x of xs) {',
  '  if (x === 0) continue; if (x < 0) break; n += visit(x);',
  '} return n; }',
  'function pair(xs, ys) { for (const x of xs) for (const y of ys) return x + y; }',
  'function recover(xs, visit) { let n = 0; for (const x of xs) {',
  '  try { n += visit(x); } catch (error) { continue; }',
  '} return n; }'
].join('\n');

function realm(dir, packed) {
  const ctx = vm.createContext({ TextEncoder, TextDecoder, atob, btoa });
  const load = file => vm.runInContext(fs.readFileSync(path.join(dir, file), 'utf8'), ctx, { timeout: 5000 });
  if (packed) load('sah-runtime.js');
  load('iteration.js');
  return ctx;
}

function tracked(log, values, close, name = 'items') {
  const it = values.values();
  const next = it.next.bind(it);
  return {
    [Symbol.iterator]() { return this; },
    get next() { log.push(name + '.next'); return next; },
    return() {
      log.push(name + '.return');
      return close ? close() : { done: true };
    }
  };
}

test('iterator lifetime matches independent native scripts', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm-iteration-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = path.join(root, 'dist'), output = path.join(root, 'out');
  fs.mkdirSync(input);
  fs.writeFileSync(path.join(input, 'iteration.js'), source);
  const config = { strength: 'off', overrides: {
    'vm.enabled': true, 'vm.coverage': 1, 'vm.scoreThreshold': 0,
    'defense.enabled': false, 'detectors.mode': 'off'
  } };
  const summary = pack({ input, output, config, strict: true, failOnFallback: true });
  assert.equal(summary.virtualized, 18);
  const native = realm(input, false), packed = realm(output, true);
  const compare = (title, observe) => t.test(title, () => {
    const run = ctx => {
      const log = [];
      return { result: observe(ctx, log), log };
    };
    const expected = run(native);
    assert.deepEqual(run(packed), expected);
  });

  await t.test('async generators separate await, yield and async delegation', async () => {
    const run = async ctx => {
      const log = [];
      const step = async action => {
        const { value, done } = await action;
        log.push([value, done]);
      };
      const prices = ctx.prices(Promise.resolve(7));
      await Promise.all([step(prices.next()), step(prices.next(4))]);
      await step(ctx.prices(Promise.reject('failure')).next());
      const interrupted = ctx.prices(5);
      await step(interrupted.next());
      await step(interrupted.throw('interrupted'));
      async function* input() {
        try { yield 8; yield 9; }
        finally { log.push('closed'); }
      }
      const stream = ctx.stream(input());
      await step(stream.next());
      await step(stream.return(11));
      const rows = ctx.rows(tracked(log, [Promise.resolve(7), 8]));
      await step(rows.next());
      await step(rows.return(13));
      const read = ctx.reader(3)(Promise.resolve(8));
      await step(read.next());
      await step(read.next());
      await step(read.next());
      return log;
    };
    assert.deepEqual(await run(packed), await run(native));
  });

  for (const method of ['return', 'throw']) {
    await compare('yield* forwards ' + method + ' and delegates cleanup', ({ relay }, log) => {
      function* items() {
        try { yield 1; yield 2; }
        catch (reason) { log.push(reason); yield 3; }
        finally { log.push('cleanup'); yield 4; }
      }
      const it = relay(items());
      const step = ({ value, done }) => [value, done];
      return [step(it.next()), step(it[method]('end')), step(it.next()), step(it.next())];
    });
  }

  await compare('stopping a suspended loop closes its source', ({ walk }, log) => {
    const cursor = walk(tracked(log, [4, 5]));
    return [cursor.next().value, cursor.return(42).value, cursor.next().done];
  });
  await compare('loop bindings retain lexical values while var remains shared', (ctx, log) => {
    for (const [fn, items] of [[ctx.collect, [2, 3, 5]], [ctx.shared, [2, 3, 5]], [ctx.fields, [{v: 2}, {v: 3}]]]) {
      for (const read of fn(items)) log.push(read());
    }
  });
  await compare('for-in includes inherited enumerable names and accepts null', ({ keys }) => {
    const value = Object.assign(Object.create({ amount: 2, unit: 3 }), { price: 4 });
    Object.defineProperty(value, 'unit', { enumerable: false, value: 1 });
    return [Array.from(keys(value)), Array.from(keys(null))];
  });
  await compare('invalid iterator and close results raise TypeError', ({ first }) => {
    assert.throws(() => first({ [Symbol.iterator]() { return 1; } }), { name: 'TypeError' });
    assert.throws(() => first({ [Symbol.iterator]() { return { next() { return true; } }; } }), { name: 'TypeError' });
    assert.throws(() => first(tracked([], [1], () => false)), { name: 'TypeError' });
  });
  await compare('early return closes nested iterators inside out', ({ pair }, log) =>
    pair(tracked(log, [1], null, 'outer'), tracked(log, [2], null, 'inner')));
  await compare('break closes the iterator', ({ scan }, log) =>
    scan(tracked(log, [-1, 2]), x => x));
  await compare('continue and exhaustion do not close, next is read only once', ({ scan }, log) =>
    scan(tracked(log, [0, 2, 3]), x => x));
  await compare('an error caught in the loop body keeps the iterator active', ({ recover }, log) =>
    recover(tracked(log, [1, 2]), x => { if (x === 1) throw new Error('skip'); return x; }));
  await compare('body error has priority over an error during close', ({ scan }, log) => {
    const reason = {};
    const xs = tracked(log, [1], () => { throw new Error('close'); });
    assert.throws(() => scan(xs, () => { throw reason; }), error => error === reason);
  });
  await compare('close error takes priority over an early return', ({ first }, log) => {
    const reason = {};
    const xs = tracked(log, [1], () => { throw reason; });
    assert.throws(() => first(xs), error => error === reason);
  });
  await compare('next failure closes the outer iterator only', ({ pair }, log) => {
    const reason = {};
    const failing = {
      [Symbol.iterator]() { return this; },
      next() { log.push('inner.next'); throw reason; },
      return() { log.push('inner.return'); return { done: true }; }
    };
    assert.throws(() => pair(tracked(log, [1], null, 'outer'), failing), error => error === reason);
  });
});
