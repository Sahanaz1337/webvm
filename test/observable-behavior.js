'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pack } = require('..');
const fixtures = require('./language-fixtures');

// Compare externally visible effects. Identity checks must run before any
// cloning, and errors created by a realm use that realm's constructors.
function load(source, runtime) {
  const realm = vm.createContext({
    TextEncoder, TextDecoder, atob, btoa,
    price: 1000, fee: 1000, quantity: 'outer'
  });
  if (runtime) runtime.runInContext(realm, { timeout: 5000 });
  vm.runInContext(source, realm, { timeout: 5000 });
  return {
    subject: realm.subject, RangeErrorClass: vm.runInContext('RangeError', realm),
    evaluate: source => vm.runInContext(source, realm, { timeout: 5000 })
  };
}

const checks = [
  {
    fixture: 'invoice',
    name: 'invoice / getter order, numeric coercion and abrupt completion',
    run({ subject }) {
      const events = [];
      const amount = (key, n) => ({ valueOf() { events.push('convert ' + key); return n; } });
      const order = {
        get price() { events.push('price'); return amount('price', 20); },
        get qty() { events.push('qty'); return amount('qty', 4); },
        get discount() { events.push('discount'); return amount('discount', 2); }
      };
      const total = subject(order);
      const failure = new Error('quantity unavailable');
      Object.defineProperty(order, 'qty', { get() { events.push('throw'); throw failure; } });
      assert.throws(() => subject(order), error => error === failure);
      return [total, events];
    },
    expected: [78, ['price', 'qty', 'convert price', 'convert qty', 'discount', 'convert discount', 'price', 'throw']]
  },
  {
    fixture: 'mutable-closure',
    name: 'account / each factory call owns independent state',
    run({ subject }) {
      const first = subject(10);
      const second = subject(10);
      assert.notEqual(first, second);
      return [first(5), second(2), first(-3), second(-4), subject(10)(0)];
    },
    expected: [15, 12, 12, 8, 10]
  },
  {
    fixture: 'mutable-closure',
    name: 'add / failed coercion leaves the captured value unchanged',
    run({ subject }) {
      const add = subject(20);
      for (const [key, value] of [['name', 'add'], ['length', 1]]) {
        assert.deepEqual(Object.getOwnPropertyDescriptor(add, key), {
          value, writable: false, enumerable: false, configurable: true
        });
      }
      const failure = new TypeError('invalid delta');
      const hints = [];
      const delta = { [Symbol.toPrimitive](hint) { hints.push(hint); throw failure; } };
      const first = add(3);
      assert.throws(() => add(delta), error => error === failure);
      return [first, add(0), add(-2), hints];
    },
    expected: [23, 23, 21, ['default']]
  },
  {
    fixture: 'async',
    name: 'quote / Promise adoption, single then lookup and rejection identity',
    async run({ subject, evaluate }) {
      const order = await evaluate(`(async function () {
        const seen = [];
        const result = subject(Promise.resolve(1)).then(n => { seen.push(n); });
        const markers = Promise.resolve().then(() => { seen.push('m1'); })
          .then(() => { seen.push('m2'); }).then(() => { seen.push('m3'); });
        await Promise.all([result, markers]);
        return seen;
      })()`);
      assert.deepEqual(Array.from(order), ['m1', 5, 'm2', 'm3']);
      const events = [];
      const failure = new TypeError('missing price');
      const input = {
        get then() {
          events.push('get');
          return function (resolve, reject) {
            assert.equal(this, input);
            events.push('call');
            resolve(6);
            reject(failure);
          };
        }
      };
      const resolved = await subject(Promise.resolve(2));
      const adopted = await subject(input);
      await assert.rejects(subject(Promise.reject(failure)), error => error === failure);
      const rejected = { get then() { events.push('throw'); throw failure; } };
      await assert.rejects(subject(rejected), error => error === failure);
      return [resolved, adopted, events];
    },
    expected: [6, 10, ['get', 'call', 'throw']]
  },
  {
    fixture: 'exception',
    name: 'validate / RangeError, object identity and signed zero',
    run({ subject, RangeErrorClass }) {
      const hints = [];
      const value = { [Symbol.toPrimitive](hint) { hints.push(hint); return 1; } };
      assert.equal(subject(value), value);
      assert.throws(() => subject(-1), error => error instanceof RangeErrorClass && error.message === 'negative');
      return [subject(-0), hints];
    },
    expected: [-0, ['number']]
  },
  {
    fixture: 'spread',
    name: 'peak / iterator consumption precedes conversion and stops on error',
    run({ subject }) {
      const events = [];
      const input = {
        [Symbol.iterator]() {
          events.push('open');
          let i = 0;
          return {
            next() {
              events.push('next');
              if (i === 2) return { done: true };
              const n = [7, 3][i++];
              return { done: false, value: { valueOf() { events.push(n); return n; } } };
            }
          };
        }
      };
      const value = subject(input);
      const failure = new Error('iterator failed');
      const bad = {
        *[Symbol.iterator]() {
          yield { valueOf() { events.push('unexpected'); return 0; } };
          events.push('throw');
          throw failure;
        }
      };
      assert.throws(() => subject(bad), error => error === failure);
      return [value, events];
    },
    expected: [7, ['open', 'next', 'next', 'next', 7, 3, 'throw']]
  },
  {
    fixture: 'direct-eval',
    name: 'subtotal / direct eval reads the parameter and local fee before globals',
    run({ subject }) {
      const hints = [];
      const price = { [Symbol.toPrimitive](hint) { hints.push(hint); return 8; } };
      return [subject(price), subject('8'), hints];
    },
    expected: [10, '82', ['default']]
  },
  {
    fixture: 'with',
    name: 'lookup / with respects receiver identity and Symbol.unscopables',
    run({ subject }) {
      const events = [];
      const quantity = {};
      const order = Object.create({
        get quantity() { assert.equal(this, order); events.push('read'); return quantity; }
      });
      assert.equal(subject(order), quantity);
      order[Symbol.unscopables] = { quantity: true };
      return [subject(order), subject({}), events];
    },
    expected: ['outer', 'outer', ['read']]
  }
];

test('max build preserves observable JavaScript behavior', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm-observable-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = path.join(root, 'dist');
  const output = path.join(root, 'out');
  fs.mkdirSync(input);
  const names = new Set(checks.map(check => check.fixture));
  for (const name of names) {
    const fixture = fixtures.find(f => f.name === name);
    assert.ok(fixture, 'missing language fixture: ' + name);
    fs.writeFileSync(path.join(input, name + '.js'), 'globalThis.subject = ' + fixture.source + ';\r\n');
  }
  const result = pack({ input, output, config: { strength: 'max' } });
  const runtime = new vm.Script(fs.readFileSync(path.join(output, 'sah-runtime.js'), 'utf8'));
  for (const check of checks) {
    await t.test(check.name, { timeout: 10000 }, async subtest => {
      const file = check.fixture + '.js';
      const read = dir => fs.readFileSync(path.join(dir, file), 'utf8');
      const original = load(read(input));
      const generated = load(read(output), runtime);
      const native = await check.run(original);
      assert.deepEqual(native, check.expected, 'invalid native expectation');
      const actual = await check.run(generated);
      assert.deepEqual(actual, native);
      if (check.fixture === 'invoice') {
        const failure = (f, value) => {
          try { f(value); } catch (error) { return [error.name, error.message]; }
          assert.fail('nullish property access should throw');
        };
        for (const value of [null, undefined]) {
          assert.deepEqual(failure(generated.subject, value), failure(original.subject, value));
        }
      }
      assert.notEqual(read(output), read(input));
      assert.ok(result.coverage.functions.filter(fn => fn.file === file).every(fn => fn.status === 'nested'));
      subtest.diagnostic(result.coverage.functions.filter(fn => fn.file === file)
        .map(fn => fn.name + '=' + fn.status).join(', '));
    });
  }
});
