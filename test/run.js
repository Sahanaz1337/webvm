'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const { compileSource } = require('../src/compiler');

const runtimeSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'crypto', 'blake3.js'), 'utf8') + '\n' + fs.readFileSync(path.join(__dirname, '..', 'src', 'runtime', 'sah-runtime.js'), 'utf8');

function run(source, expr, extra = {}) {
  const { code, definitions } = compileSource(source);
  const sandbox = Object.assign({
    console, Math, JSON, Object, Array, String, Number, Boolean, Promise, Reflect, TextEncoder, Uint8Array,
    TypeError, ReferenceError, Error, RegExp, Map, Set, parseInt, parseFloat, isNaN, setTimeout
  }, extra);
  vm.createContext(sandbox);
  vm.runInContext(runtimeSrc, sandbox);
  for (const d of definitions) sandbox.__defs = (sandbox.__defs || 0) + 1;
  const reg = definitions.map((d) => `__sah.define(${d.id}, ${JSON.stringify(d)});`).join('\n');
  vm.runInContext(reg, sandbox);
  vm.runInContext(code, sandbox);
  const val = vm.runInContext(expr, sandbox);
  return { val, definitions, code };
}

const tests = [
  {
    name: 'arithmetic + params',
    src: 'function f(a,b){ return a + b * 2; }',
    expr: 'f(3,4)', expect: 11, defs: 1
  },
  {
    name: 'for loop + if + compound assign',
    src: 'function f(n){ let s = 0; for (let i = 0; i <= n; i++) { if (i % 2 === 0) s += i; } return s; }',
    expr: 'f(10)', expect: 30, defs: 1
  },
  {
    name: 'while / break / continue',
    src: 'function f(n){ let i = 0, s = 0; while (true) { i++; if (i > n) break; if (i % 3 === 0) continue; s += i; } return s; }',
    expr: 'f(10)', expect: 37, defs: 1
  },
  {
    name: 'do-while',
    src: 'function f(){ let i = 0; do { i++; } while (i < 5); return i; }',
    expr: 'f()', expect: 5, defs: 1
  },
  {
    name: 'objects / arrays / methods / template',
    src: 'function f(name){ const o = { name, tags: ["a", "b"] }; return `${o.name}:${o.tags.join("-")}`; }',
    expr: 'f("x")', expect: 'x:a-b', defs: 1
  },
  {
    name: 'try / catch / throw',
    src: 'function f(x){ try { if (x < 0) throw new Error("neg"); return x * 2; } catch (e) { return e.message; } }',
    expr: 'JSON.stringify([f(5), f(-1)])', expect: JSON.stringify([10, 'neg']), defs: 1
  },
  {
    name: 'logical / ternary / typeof / nullish',
    src: 'function f(a){ const t = typeof a; const v = (a && a.x) ?? "none"; return [t, v, a ? 1 : 2]; }',
    expr: 'JSON.stringify([f(null), f({x: 7})])',
    expect: JSON.stringify([[ 'object', 'none', 2 ], [ 'object', 7, 1 ]]),
    defs: 1
  },
  {
    name: 'this + arguments',
    src: 'function f(a){ let s = 0; for (let i = 0; i < arguments.length; i++) s += arguments[i]; return s + this.v + a; }',
    expr: 'f.call({v: 100}, 1, 2, 3)', expect: 107, defs: 1
  },
  {
    name: 'update expressions',
    src: 'function f(){ let i = 0; const a = i++; const b = ++i; return [a, b, i]; }',
    expr: 'JSON.stringify(f())', expect: JSON.stringify([0, 2, 2]), defs: 1
  },
  {
    name: 'new + instanceof + in',
    src: 'function f(){ const d = new Date(0); return [d instanceof Date, "x" in {x:1}]; }',
    expr: 'JSON.stringify(f())', expect: JSON.stringify([true, true]), defs: 1, extra: { Date }
  },
  {
    name: 'ineligible: closure stays original',
    src: 'function makeAdder(x){ return function(y){ return x + y; }; }',
    expr: 'makeAdder(3)(4)', expect: 7, defs: 0
  },
  {
    name: 'ineligible: recursion stays original',
    src: 'function fact(n){ return n <= 1 ? 1 : n * fact(n - 1); }',
    expr: 'fact(6)', expect: 720, defs: 0
  }
];

(async () => {
  let pass = 0, fail = 0;
  for (const t of tests) {
    try {
      const { val, definitions } = run(t.src, t.expr, t.extra || {});
      assert.strictEqual(val, t.expect);
      assert.strictEqual(definitions.length, t.defs);
      console.log('  ok   ' + t.name);
      pass++;
    } catch (e) {
      console.log('  FAIL ' + t.name + ' -> ' + e.message);
      fail++;
    }
  }
  // async test
  try {
    const { val, definitions } = run(
      'async function f(x){ const v = await Promise.resolve(x * 2); return v + 1; }',
      'f(20)'
    );
    const r = await val;
    assert.strictEqual(r, 41);
    assert.strictEqual(definitions.length, 1);
    console.log('  ok   async/await');
    pass++;
  } catch (e) {
    console.log('  FAIL async/await -> ' + e.message);
    fail++;
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
