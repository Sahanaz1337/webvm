'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pack } = require('..');

const source = [
  'function power(a, b) { return a ** b; }',
  'function raise(a, b) { a **= b; return a; }',
  'function positive(a) { return +a; }'
].join('\n');

function realm(dir, packed) {
  const context = vm.createContext({ TextEncoder, TextDecoder, atob, btoa });
  function load(file) {
    vm.runInContext(fs.readFileSync(path.join(dir, file), 'utf8'), context, { timeout: 5000 });
  }
  if (packed) load('sah-runtime.js');
  load('numbers.js');
  return context;
}

// Compare primitives directly to preserve BigInts, signed zero and NaN.
function result(fn, ...args) {
  try { return { value: fn(...args) }; }
  catch (error) { return { throws: error.name }; }
}

test('numeric operators match independent native scripts', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm-numbers-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = path.join(root, 'dist'), output = path.join(root, 'out');
  fs.mkdirSync(input);
  fs.writeFileSync(path.join(input, 'numbers.js'), source);
  const config = { strength: 'off', overrides: {
    'vm.enabled': true, 'vm.coverage': 1, 'vm.scoreThreshold': 0,
    'defense.enabled': false, 'detectors.mode': 'off'
  } };
  const summary = pack({ input, output, config, strict: true, failOnFallback: true });
  assert.equal(summary.virtualized, 3);

  async function compare(title, observe) {
    await t.test(title, () => {
      const expected = observe(realm(input, false));
      assert.deepEqual(observe(realm(output, true)), expected);
    });
  }

  await compare('** and **= preserve BigInt results, mixed-type errors and numeric edge cases', ctx => {
    const pairs = [
      [2n, 130n], [9007199254740993n, 3n], [0n, 0n], [-3n, 5n], [2n, -1n],
      [2n, 3], [2, 3n], [-0, 3], [-0, -3], [-4, 0.5], [NaN, 0], ['3', '2']
    ];
    return [ctx.power, ctx.raise].map(fn => pairs.map(args => result(fn, ...args)));
  });

  await compare('** converts left then right once and stops after an abrupt conversion', ctx => {
    const events = [], failure = {};
    function operand(name, value) {
      return { [Symbol.toPrimitive](hint) {
        events.push([name, hint]);
        if (value === failure) throw failure;
        return value;
      } };
    }
    const value = result(ctx.power, operand('base', 3n), operand('exponent', 4n));
    assert.throws(() => ctx.power(operand('fail', failure), operand('unreached', 2)), e => e === failure);
    return { value, events };
  });

  await compare('unary plus uses ToNumber for primitive and boxed inputs', ctx =>
    [0, -0, NaN, Infinity, '', ' -0 ', '0x20', false, null, undefined,
      Symbol('x'), 0n, 9007199254740993n, Object(5n)].map(x => result(ctx.positive, x)));

  await compare('unary plus requests a numeric primitive once and propagates the original exception', ctx => {
    const hints = [], failure = {};
    const value = result(ctx.positive, { [Symbol.toPrimitive](hint) { hints.push(hint); return 9n; } });
    assert.throws(() => ctx.positive({ valueOf() { throw failure; } }), e => e === failure);
    return { value, hints };
  });

  await compare('** does not read a replaced Math.pow', ctx => {
    vm.runInContext('Object.defineProperty(Math, "pow", { get() { throw new Error("pow read"); } })', ctx);
    return [ctx.power(3, 4), ctx.raise(-2, 3)];
  });

  await compare('unary plus does not read a shadowed global Number', ctx => {
    vm.runInContext('Object.defineProperty(globalThis, "Number", { get() { throw new Error("Number read"); } })', ctx);
    return [ctx.positive('12'), ctx.positive('-0')];
  });
});
