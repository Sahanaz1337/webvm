'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pack } = require('..');

const arities = [0, 1, 2, 3, 4, 5, 6, 7, 9];
const forms = { plain: 'target', method: 'target.collect', construct: 'new target' };

function build(t, variants, source) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm-calls-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = path.join(root, 'dist');
  const output = path.join(root, 'out');
  fs.mkdirSync(input);
  fs.writeFileSync(path.join(input, 'calls.js'), source);
  const config = { strength: 'max', overrides: { 'vm.isa.handlerVariants': variants } };
  const result = pack({ input, output, config, strict: true });
  assert.equal(result.coverage.skipped, 0);
  assert.equal(result.coverage.fallback, 0);
  const native = vm.createContext({});
  const built = vm.createContext({ TextEncoder, TextDecoder, atob, btoa });
  vm.runInContext(source, native, { timeout: 5000 });
  for (const file of ['sah-runtime.js', 'calls.js']) {
    vm.runInContext(fs.readFileSync(path.join(output, file), 'utf8'), built, { timeout: 5000 });
  }
  return { native, built, stats: () => structuredClone(built.__sah.executionStats()) };
}

// Keep exactly one call per function. The observation code, callbacks and
// constructors execute outside the fixture so they cannot inflate its totals.
function countFixture() {
  const statements = [];
  for (const [kind, callee] of Object.entries(forms)) {
    for (const n of arities) {
      const args = Array.from({ length: n }, (_, i) => i + 1).join(', ');
      const name = kind + n;
      statements.push('globalThis.' + name + ' = function ' + name + '(target) { return ' + callee + '(' + args + '); };');
    }
  }
  return statements.join('\n');
}

function collect(kind, invoke) {
  if (kind === 'plain') {
    return invoke(function (...args) {
      assert.equal(this, undefined);
      return args;
    });
  }
  if (kind === 'method') {
    const receiver = { collect(...args) { assert.equal(this, receiver); return args; } };
    return invoke(receiver);
  }
  class Inventory {
    constructor(...args) {
      assert.equal(new.target, Inventory);
      this.args = args;
    }
  }
  const item = invoke(Inventory);
  assert.ok(item instanceof Inventory);
  return item.args;
}

const semantics = [
  'globalThis.plain = function plain(fn, value) { return fn(value); };',
  'globalThis.method = function method(obj, value) { return obj.read(value); };',
  'globalThis.construct = function construct(Type, value) { return new Type(value); };',
  'globalThis.fixed = function fixed(obj, arg) { return obj.read(arg()); };',
  'globalThis.computed = function computed(obj, key, arg) { return obj[key()](arg()); };'
].join('\n');

function orderOfEvaluation(subject) {
  const log = [];
  const token = {};
  for (const computed of [false, true]) {
    const receiver = {
      get read() {
        log.push('get');
        return function (value) {
          assert.equal(this, receiver);
          log.push('invoke');
          return value;
        };
      }
    };
    const key = () => { log.push('key'); return 'read'; };
    const arg = () => {
      log.push('arg');
      // Replacing the property must not replace the method already obtained.
      Object.defineProperty(receiver, 'read', { value: () => null });
      return token;
    };
    const value = computed ? subject.computed(receiver, key, arg) : subject.fixed(receiver, arg);
    assert.equal(value, token);
  }
  return log;
}

function checkCalls(subject) {
  const token = {};
  const failure = new Error('fixture exception');
  function shadow(fn) {
    const trap = { get() { throw new Error('read a shadowed call helper'); } };
    return Object.defineProperties(fn, { apply: trap, call: trap });
  }
  const identity = shadow(function (value) { return value; });
  assert.equal(subject.plain(identity, token), token);
  assert.equal(subject.method({ read: identity }, token), token);
  const Factory = shadow(class Factory { constructor(value) { return value; } });
  assert.equal(subject.construct(Factory, token), token);

  function throwing() { throw failure; }
  const sameError = error => error === failure;
  assert.throws(() => subject.plain(throwing, token), sameError);
  assert.throws(() => subject.method({ read: throwing }, token), sameError);
  assert.throws(() => subject.construct(throwing, token), sameError);
  assert.throws(() => subject.plain(null, token), { name: 'TypeError' });
  assert.throws(() => subject.construct(() => token, token), { name: 'TypeError' });

  let evaluated = 0;
  const arg = () => ++evaluated;
  assert.throws(() => subject.fixed({ get read() { throw failure; } }, arg), sameError);
  assert.throws(() => subject.fixed(null, arg), { name: 'TypeError' });
  assert.equal(evaluated, 0);
  assert.throws(() => subject.fixed({ read: 0 }, arg), { name: 'TypeError' });
  assert.equal(evaluated, 1);
  assert.equal(subject.plain(identity, token), token);
}

for (const variants of [1, 3, 8]) {
  test('max / argument order, receiver, constructor and counters / ' + variants, t => {
    const { native, built, stats } = build(t, variants, countFixture());
    const expected = Object.fromEntries(Object.keys(forms).map(kind => [kind, Array(variants).fill(0)]));
    assert.equal(stats().handlerVariants, variants);
    assert.deepEqual(stats().callHandlers, expected);
    for (const kind of Object.keys(forms)) {
      for (const n of arities) {
        const name = kind + n;
        const reference = collect(kind, native[name]);
        assert.deepEqual(reference, Array.from({ length: n }, (_, i) => i + 1));
        assert.deepEqual(collect(kind, built[name]), reference, name);
        expected[kind][n + 1 < variants ? n + 1 : 0]++;
        assert.deepEqual(stats().callHandlers, expected, 'after ' + name);
      }
    }
    t.diagnostic(JSON.stringify(stats().callHandlers));
  });

  test('max / getter before arguments, shadowed helpers and exceptions / ' + variants, t => {
    const { native, built } = build(t, variants, semantics);
    const reference = orderOfEvaluation(native);
    assert.deepEqual(reference, ['get', 'arg', 'invoke', 'key', 'get', 'arg', 'invoke']);
    assert.deepEqual(orderOfEvaluation(built), reference);
    checkCalls(native);
    checkCalls(built);
  });
}
