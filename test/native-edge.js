'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pack } = require('..');
const fixtures = require('./language-fixtures');

const sources = new Map(fixtures.map(f => [f.name, f.source]));
sources.set('two-awaits', 'async function twice(p, follow) { const a = await p; const b = await follow(a); return b + 1; }');

const checks = [
  ['invoice', 'invoice / a conversion changes the next property read', ({ subject }) => {
    const events = [];
    const line = {
      get price() {
        events.push('price');
        return { valueOf() { events.push('coerce'); line.rebate = 4n; return 6n; } };
      },
      get qty() { events.push('qty'); return 3n; },
      get discount() { events.push('discount'); return line.rebate; }
    };
    const amount = subject(line);
    Object.defineProperty(line, 'qty', { value: 3 });
    assert.throws(() => subject(line), { name: 'TypeError' });
    return [amount, events];
  }],
  ['mutable-closure', 'account / numeric type errors leave both accounts usable', ({ subject }) => {
    const left = subject(1n), right = subject('prefix');
    assert.throws(() => left(1), { name: 'TypeError' });
    return [right(2n), left(8n), right(3), left(-3n)];
  }],
  ['mutable-closure', 'add / compound assignment reads its old value before reentry', ({ subject }) => {
    const add = subject(3);
    let inner;
    const outer = add({ valueOf() { inner = add(20); return 4; } });
    return [inner, outer, add(1)];
  }],
  ['async', 'quote / nested thenables settle once, with deferred conversion', async ({ subject }) => {
    const trace = [];
    const inner = { then(resolve) {
      trace.push('inner');
      resolve({ valueOf() { trace.push('convert'); return 15; } });
      throw new Error('after settlement');
    } };
    const result = subject({ then(resolve) { trace.push('outer'); resolve(inner); resolve(0); } });
    trace.push('returned');
    await Promise.resolve();
    trace.push('tick');
    return [await result, trace];
  }],
  ['two-awaits', 'twice / second await preserves fulfilment and rejection order', async realm => {
    const events = await vm.runInContext(`(async () => {
      const trace = [], reason = {};
      const yes = subject(Promise.resolve(7), n => {
        trace.push('first', n);
        return Promise.resolve(n * 2);
      }).then(n => trace.push('value', n));
      const no = subject(1, n => {
        trace.push('second', n);
        return Promise.reject(reason);
      }).then(() => trace.push('unexpected'), e => trace.push('rejected', e === reason));
      const ticks = Promise.resolve().then(() => trace.push('t1'))
        .then(() => trace.push('t2')).then(() => trace.push('t3'));
      await Promise.all([yes, no, ticks]);
      return trace;
    })()`, realm, { timeout: 5000 });
    assert.ok(events.includes(15) && events.includes(true));
    return Array.from(events);
  }],
  ['exception', 'validate / use the current constructor only after a negative comparison', realm => {
    const trace = [];
    class LocalError extends Error { constructor(message) { super(message); trace.push(message); } }
    const value = { valueOf() { trace.push('convert'); realm.RangeError = LocalError; return -1; } };
    assert.throws(() => realm.subject(value), LocalError);
    return trace;
  }],
  ['spread', 'peak / iterator cleanup and abrupt completion', ({ subject }) => {
    const events = [], reason = {};
    function* items() {
      try { yield { valueOf() { events.push('convert'); throw reason; } }; }
      finally { events.push('finally'); }
    }
    assert.throws(() => subject(items()), error => error === reason);
    // A throwing iterator-result getter does not trigger IteratorClose in call spread.
    const bad = {
      [Symbol.iterator]() { return this; },
      next() { return { get value() { events.push('value'); throw reason; } }; },
      return() { events.push('return'); return {}; }
    };
    assert.throws(() => subject(bad), error => error === reason);
    return events;
  }],
  ['direct-eval', 'subtotal / rebinding eval changes which callable receives the source', realm => {
    const intrinsic = vm.runInContext('eval', realm);
    const calls = [], token = {};
    realm.eval = function (text) { calls.push([text, this === undefined]); return token; };
    assert.equal(realm.subject(9), token);
    realm.eval = intrinsic;
    return [calls, realm.subject(9)];
  }],
  ['direct-eval', 'subtotal / host forbids string code generation', realm => {
    const LocalEvalError = vm.runInContext('EvalError', realm);
    assert.throws(() => realm.subject(9), LocalEvalError);
  }, { codeGeneration: { strings: false } }],
  ['with', 'lookup / unresolved names, null and live outer lexical bindings', realm => {
    assert.throws(() => realm.subject({}), { name: 'ReferenceError' });
    assert.throws(() => realm.subject(null), { name: 'TypeError' });
    vm.runInContext('let quantity = 17', realm);
    const first = realm.subject({});
    vm.runInContext('quantity = 23', realm);
    const hidden = { quantity: 1, [Symbol.unscopables]: { quantity: true } };
    return [first, realm.subject(hidden), realm.subject({ quantity: 9 })];
  }],
  ['with', 'lookup / proxy binding checks and abrupt unscopables lookup', ({ subject }) => {
    const events = [], failure = {};
    let fail = false;
    const order = new Proxy({ quantity: 12 }, {
      has(target, key) { events.push('has ' + String(key)); return Reflect.has(target, key); },
      get(target, key, receiver) {
        events.push('get ' + String(key));
        if (fail && key === Symbol.unscopables) throw failure;
        return Reflect.get(target, key, receiver);
      }
    });
    const quantity = subject(order);
    fail = true;
    assert.throws(() => subject(order), error => error === failure);
    return [quantity, events];
  }]
];

test('max / observable edge cases against independent native scripts', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm-native-edge-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const input = path.join(root, 'dist'), output = path.join(root, 'out');
  fs.mkdirSync(input);
  for (const name of new Set(checks.map(([name]) => name))) {
    const source = sources.get(name);
    assert.ok(source, name);
    fs.writeFileSync(path.join(input, name + '.js'), 'globalThis.subject = ' + source + ';');
  }
  const { coverage } = pack({ input, output, config: { strength: 'max' }, strict: true });
  assert.equal(coverage.nested, coverage.total);
  assert.equal(coverage.total, new Set(checks.map(([name]) => name)).size + 1);
  for (const [name, title, run, contextOptions] of checks) {
    await t.test(title, { timeout: 10000 }, async () => {
      function load(dir) {
        const realm = vm.createContext({ TextEncoder, TextDecoder, atob, btoa }, contextOptions);
        const include = file => vm.runInContext(fs.readFileSync(path.join(dir, file), 'utf8'), realm, { timeout: 5000 });
        if (dir === output) include('sah-runtime.js');
        include(name + '.js');
        return realm;
      }
      const expected = await run(load(input));
      assert.deepEqual(await run(load(output)), expected);
    });
  }
});
