'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const { compileSource } = require('../src/compiler');
const { registerAll } = require('./helper');

const runtimeSrc =
  fs.readFileSync(path.join(__dirname, '..', 'src', 'crypto', 'blake3.js'), 'utf8') + '\n' +
  fs.readFileSync(path.join(__dirname, '..', 'src', 'runtime', 'sah-runtime.js'), 'utf8');

function run(src, expr, opts = {}) {
  const r = compileSource(src, opts);
  const sb = {
    console, Math, JSON, Object, Array, String, Number, Boolean, Promise, Reflect, Symbol, Set, Map, Date,
    TypeError, ReferenceError, Error, RegExp, parseInt, parseFloat
  };
  vm.createContext(sb);
  vm.runInContext(runtimeSrc, sb);
  registerAll(sb, r.definitions);
  vm.runInContext(r.code, sb);
  return { val: vm.runInContext(expr, sb), defs: r.definitions };
}

(async () => {
  let pass = 0, fail = 0;
  const t = async (name, fn) => {
    try { await fn(); console.log('  ok   ' + name); pass++; }
    catch (e) { console.log('  FAIL ' + name + ' -> ' + e.message); fail++; }
  };

  await t('closure shared mutation (counter)', () => {
    const { val, defs } = run(
      'function makeCounter(){ let n = 0; return () => { n += 1; return n; }; } const c = makeCounter(); window.__r = [c(), c(), c()];'.replace('window.', 'globalThis.'),
      'JSON.stringify(globalThis.__r)'
    );
    assert.strictEqual(val, '[1,2,3]');
    assert(defs.length >= 2);
  });

  await t('two independent closures do not share cells', () => {
    const { val } = run(
      'function makeC(){ let n = 0; return () => ++n; } const a = makeC(), b = makeC(); globalThis.__r = [a(), a(), b()];',
      'JSON.stringify(globalThis.__r)'
    );
    assert.strictEqual(val, '[1,2,1]');
  });

  await t('three-level nested capture', () => {
    const { val } = run(
      'function f(a){ return function(b){ return function(c){ return a + b + c; }; }; } globalThis.__r = f(1)(2)(3);',
      'globalThis.__r'
    );
    assert.strictEqual(val, 6);
  });

  await t('closure loop inside VM iterating closure', () => {
    const { val } = run(
      'function f(arr){ let s = 0; for (const x of arr) { s += x; } return s; } globalThis.__r = f([1,2,3,4]);',
      'globalThis.__r'
    );
    assert.strictEqual(val, 10);
  });

  await t('for-in + destructuring params & vars', () => {
    const { val } = run(
      'function f(o){ let keys = ""; for (const k in o) keys += k; const {a, b: c} = o; const [x, y] = [3, 4]; return [keys, a, c, x, y]; } globalThis.__r = JSON.stringify(f({a:1, b:2}));',
      'globalThis.__r'
    );
    assert.strictEqual(val, JSON.stringify(['ab', 1, 2, 3, 4]));
  });

  await t('destructuring param', () => {
    const { val } = run('function f({x, y}){ return x + y; } globalThis.__r = f({x: 4, y: 9});', 'globalThis.__r');
    assert.strictEqual(val, 13);
  });

  await t('recursion virtualized', () => {
    const { val, defs } = run('function fib(n){ return n <= 1 ? n : fib(n - 1) + fib(n - 2); } globalThis.__r = fib(10);', 'globalThis.__r');
    assert.strictEqual(val, 55);
    assert.strictEqual(defs.length, 1);
  });

  await t('nestedVM runs inner program inside outer bytecode interpreter', () => {
    const { val, defs } = run(
      'function spin(a, b){ let s = 0; for (let i = 0; i < b; i++) { if (i % 2 === 0) s += i * a; } return s; } globalThis.__r = spin(3, 10);',
      'globalThis.__r',
      { nestedVM: true }
    );
    assert.strictEqual(val, 60);
    const target = defs.find((d) => d.nested);
    assert(target, 'expected nested inner program compiled');
  });

  await t('closures also work alongside AST obfuscation path', () => {
    const { val } = run('function outer(v){ function inner(k){ return v * k; } return inner(4); } globalThis.__r = outer(5);', 'globalThis.__r');
    assert.strictEqual(val, 20);
  });

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
