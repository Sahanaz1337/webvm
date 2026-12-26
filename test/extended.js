'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const { compileSource } = require('../src/compiler');
const { obfuscateAst } = require('../src/compiler/obfuscate');
const blake3 = require('../src/crypto/blake3.js');
const { pack } = require('../src/packer');
const { webvm } = require('../src/plugins/vite');
const { WebvmPlugin } = require('../src/plugins/webpack');

const runtimeSrc =
  fs.readFileSync(path.join(__dirname, '..', 'src', 'crypto', 'blake3.js'), 'utf8') + '\n' +
  fs.readFileSync(path.join(__dirname, '..', 'src', 'runtime', 'sah-runtime.js'), 'utf8');

function execPacked(src, expr, opts = {}) {
  const r = compileSource(src, opts);
  const sb = {
    console, Math, JSON, Object, Array, String, Number, Boolean, Promise, Reflect, TextEncoder, Uint8Array,
    TypeError, ReferenceError, Error, RegExp, Map, Set, Date, parseInt, parseFloat, isNaN
  };
  vm.createContext(sb);
  vm.runInContext(runtimeSrc, sb);
  for (const d of r.definitions) vm.runInContext(`__sah.define(${d.id}, ${JSON.stringify(d)})`, sb);
  vm.runInContext(r.code, sb);
  return { val: vm.runInContext(expr, sb), defs: r.definitions, r };
}

(async () => {
  let pass = 0, fail = 0;
  const t = (name, fn) => Promise.resolve().then(fn).then(
    () => { console.log('  ok   ' + name); pass++; },
    (e) => { console.log('  FAIL ' + name + ' -> ' + e.message); fail++; }
  );

  await t('BLAKE3 official vectors (35 cases, hash/keyed/derive/xof)', () => {
    const tv = JSON.parse(fs.readFileSync(path.join(__dirname, 'vectors', 'blake3.json'), 'utf8'));
    for (const c of tv.cases) {
      const input = new Uint8Array(c.input_len).map((_, i) => i % 251);
      assert.strictEqual(blake3.toHex(blake3.hashBytes(input, 131)), c.hash);
      assert.strictEqual(blake3.toHex(blake3.keyedHashBytes(input, tv.key, 131)), c.keyed_hash);
      assert.strictEqual(blake3.toHex(blake3.deriveKeyBytes(tv.context_string, input, 131)), c.derive_key);
    }
  });

  await t('switch + fallthrough + default + break', () => {
    const { val, defs } = execPacked(
      'function f(x){ let r = ""; switch (x) { case 1: r += "a"; break; case 2: r += "b"; default: r += "d"; } return r; }',
      '[f(1), f(2), f(9)].join(",")'
    );
    assert.strictEqual(val, 'a,bd,d');
    assert.strictEqual(defs.length, 1);
  });

  await t('arrow functions virtualized', () => {
    const { val, defs } = execPacked('const f = (a, b) => a * b + 1;', 'f(6, 7)');
    assert.strictEqual(val, 43);
    assert.strictEqual(defs.length, 1);
  });

  await t('object methods + class methods (this)', () => {
    const src = `
      const obj = { v: 10, m(a){ return this.v + a; } };
      class K { constructor(){ this.v = 5; } get(){ return this.v * 2; } }
      window.__out = [obj.m(3), new K().get()];
    `;
    const sb = { window: {}, console };
    vm.createContext(sb);
    vm.runInContext(runtimeSrc, sb);
    const r = compileSource(src);
    for (const d of r.definitions) sb.__sah.define(d.id, d);
    vm.runInContext(r.code, sb);
    assert.deepStrictEqual(Array.from(sb.window.__out), [13, 10]);
    assert.strictEqual(r.definitions.length, 3);
  });

  await t('per-function opcode permutation active', () => {
    const { defs } = execPacked('function f(a){ return a + 1; } function g(a){ return a * 2; }', '0');
    assert(defs.length >= 2);
    assert(defs[0].perm && defs[1].perm, 'perm table present');
    assert.notStrictEqual(JSON.stringify(defs[0].perm.slice(0, 30)), JSON.stringify(defs[1].perm.slice(0, 30)));
  });

  await t('tamper const pool -> decryption key changes -> execution fails', () => {
    const r = compileSource('function f(a){ return a + 100; }');
    const d = JSON.parse(JSON.stringify(r.definitions[0]));
    // flip a const value -> derived BLAKE3 key differs -> keystream wrong
    d.consts = d.consts.map((c, i) => (typeof c === 'number' ? c + 7 : c + 'tampered'));
    const sb = { console, Math, JSON, Object, Array, String, Number, Boolean, Promise, Reflect, TextEncoder, Uint8Array, TypeError, ReferenceError, Error };
    vm.createContext(sb);
    vm.runInContext(runtimeSrc, sb);
    sb.__sah.define(d.id, d);
    let threw = false, val;
    try { val = sb.__sah.exec(d.id, [1], null); } catch (e) { threw = true; }
    assert(threw || val !== 101, 'tampered const must not yield original result (got ' + val + ')');
  });

  await t('AST string-array + identifier renaming preserves semantics', () => {
    const src = 'function greet(name){ const prefix = "hello world"; return prefix + ", " + name.toUpperCase(); } window.res = greet("sahanaz");';
    const ob = obfuscateAst(src, { stringArray: true, stringThreshold: 3, identifierRenaming: true });
    assert(!ob.includes('hello world'), 'plaintext string should not appear');
    const sb = { window: {} };
    vm.createContext(sb);
    vm.runInContext(ob, sb);
    assert.strictEqual(sb.window.res, 'hello world, SAHANAZ');
  });

  await t('Vite plugin runs packer in place', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm-vite-'));
    fs.writeFileSync(path.join(d, 'index.html'), '<html><head></head><body><script src="bundle.js"></script></body></html>');
    fs.writeFileSync(path.join(d, 'bundle.js'), 'function calc(a){ return a * 10 + 1; } window.calcRes = calc(5);');
    const plugin = webvm({ outDir: d, fullConfig: JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'root', 'sahanaz1337', 'sah.config.full.json'), 'utf8')), logger: false });
    plugin.writeBundle.handler({ dir: d });
    plugin.closeBundle();
    const html = fs.readFileSync(path.join(d, 'index.html'), 'utf8');
    assert.strictEqual((html.match(/sah-runtime\.js/g) || []).length, 1);
    const js = fs.readFileSync(path.join(d, 'bundle.js'), 'utf8');
    assert(js.includes('__sah.exec'));
    // run bundle.js in VM
    const sb = { window: {}, console, Promise, TextEncoder, Uint8Array, Math, JSON, Object, Array };
    vm.createContext(sb);
    vm.runInContext(fs.readFileSync(path.join(d, 'sah-runtime.js'), 'utf8'), sb);
    vm.runInContext(js, sb);
    assert.strictEqual(sb.window.calcRes, 51);
  });


  await t('Webpack plugin packs output directory', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm-wp-'));
    fs.writeFileSync(path.join(d, 'index.html'), '<html><head></head><body><script src="app.js"></script></body></html>');
    fs.writeFileSync(path.join(d, 'app.js'), 'function f(a){ return a + 5; } window.r = f(2);');
    let cbErr = null;
    const compilation = { outputOptions: { path: d } };
    const fakeCompiler = {
      context: d,
      hooks: {
        afterEmit: { tap(name, fn) { fn(compilation); } },
        done: { tapAsync(name, fn) { fn({ compilation }, (e) => { cbErr = e; }); } }
      }
    };
    new WebvmPlugin({ logger: false }).apply(fakeCompiler);
    assert(!cbErr, cbErr && cbErr.message);
    assert(fs.readFileSync(path.join(d, 'app.js'), 'utf8').includes('__sah.exec'));
  });

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
