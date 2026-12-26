'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { compileSource } = require('../src/compiler');
const { pack } = require('../src/packer');

const RICH_SOURCE = [
  'globalThis.ops = function ops(a, b, obj, Ctor) {',
  '  let x = a + b;',
  '  let y = (a - b) * 3;',
  '  let z = (x / 2) + (y % 5) + (2 ** 3);',
  '  let bits = ((a & 7) | (b & 3) ^ 5) + (1 << 2) + (16 >> 1) + (-1 >>> 28);',
  '  let cmp = (a < b ? 1 : 0) + (a > b ? 2 : 0) + (a <= b ? 4 : 0) + (a >= b ? 8 : 0);',
  '  let eq = (a == b ? 1 : 0) + (a != b ? 2 : 0) + (a === b ? 4 : 0) + (a !== b ? 8 : 0);',
  '  let rel = ("k" in obj ? 1 : 0) + (new Ctor() instanceof Ctor ? 2 : 0);',
  '  let un = (-a) + (!0 ? 1 : 0) + (~b) + (typeof obj === "object" ? 1 : 0) + (void 0 === undefined ? 1 : 0);',
  '  let u = a;',
  '  let u1 = u++;',
  '  let u2 = ++u;',
  '  let u3 = u--;',
  '  let u4 = --u;',
  '  let total = z + bits + cmp + eq + rel + un + u1 + u2 + u3 + u4 + obj.k;',
  '  for (let i = 0; i < 6; i++) total = total + (i * 2 - 1);',
  '  return total;',
  '};',
  'globalThis.bigintUpdate = function bigintUpdate(n) {',
  '  const first = n++;',
  '  const second = ++n;',
  '  return [first, second, n];',
  '};'
].join('\n');

function buildBundle(t, overrides, source = RICH_SOURCE) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm-variants-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = path.join(root, 'dist');
  const output = path.join(root, 'out');
  fs.mkdirSync(input);
  fs.writeFileSync(path.join(input, 'app.js'), source);
  const summary = pack({ input, output, config: { strength: 'max', overrides }, strict: true });
  assert.equal(summary.coverage.fallback, 0);
  const native = vm.createContext({});
  const built = vm.createContext({ TextEncoder, TextDecoder, atob, btoa });
  vm.runInContext(source, native, { timeout: 5000 });
  for (const file of ['sah-runtime.js', 'app.js']) {
    vm.runInContext(fs.readFileSync(path.join(output, file), 'utf8'), built, { timeout: 5000 });
  }
  return { native, built, summary };
}

test('compiler assigns randomized multi-variant opcode tables and varies selections across compiles', () => {
  const src = 'function f(a, b) { return (a + b) + (a + b) + (a - b) + (a * b) + (a + 1) + (b + 2); }';
  const r1 = compileSource(src, { handlerVariants: 8, handlerDecoys: 16, opcodeRandomization: true, nestedVM: false });
  const r2 = compileSource(src, { handlerVariants: 8, handlerDecoys: 16, opcodeRandomization: true, nestedVM: false });
  const m1 = r1.definitions[0];
  const m2 = r2.definitions[0];
  assert.equal(m1.variants, 8);
  assert.equal(m1.perm.length, 72 * 8 + 16);
  assert.equal(m1.vmap.length, m1.perm.length);
  // Every semantic opcode 0..71 has all 8 variants represented in the first 72*8 slots.
  const perOp = Array.from({ length: 72 }, () => new Set());
  for (let i = 0; i < 72 * 8; i++) {
    const op = m1.perm[i];
    const v = m1.vmap[i];
    assert.ok(op >= 0 && op < 72);
    assert.ok(v >= 0 && v < 8);
    perOp[op].add(v);
  }
  for (let op = 0; op < 72; op++) assert.equal(perOp[op].size, 8, 'opcode ' + op + ' has 8 variants');
  // Independent compilations randomize permutation and variant layout.
  assert.notDeepEqual(m1.perm.slice(0, 64), m2.perm.slice(0, 64));
  assert.notDeepEqual(m1.vmap.slice(0, 64), m2.vmap.slice(0, 64));
  assert.notDeepEqual(m1.code.slice(0, 24), m2.code.slice(0, 24));
});

for (const variants of [1, 3, 6, 8]) {
  test('runtime executes randomized handler variants with native JS equivalence / variants=' + variants, t => {
    const { native, built } = buildBundle(t, {
      'vm.isa.handlerVariants': variants,
      'vm.nested.enabled': false
    });
    class Box {}
    for (const [a, b] of [[7, 3], [2, 9], [-4, -4], [0, 5]]) {
      const ref = native.ops(a, b, { k: 11 }, Box);
      const got = built.ops(a, b, { k: 11 }, Box);
      assert.equal(got, ref);
    }
    assert.deepEqual(Array.from(built.bigintUpdate(10n)), Array.from(native.bigintUpdate(10n)));
    const stats = built.__sah.executionStats();
    assert.equal(stats.handlerVariants, variants);
    assert.equal(stats.variantHits.length, variants);
    const totalVariantHits = stats.variantHits.reduce((s, n) => s + n, 0);
    const totalInstructions = stats.engines.reduce((s, e) => s + e.instructions, 0);
    assert.equal(totalVariantHits, totalInstructions);
    for (const e of stats.engines) {
      assert.equal(e.variantHits.length, variants);
      assert.equal(e.variantHits.reduce((s, n) => s + n, 0), e.instructions);
    }
    if (variants === 1) {
      assert.ok(stats.variantHits[0] > 0);
    } else {
      const activeCount = stats.variantHits.filter(n => n > 0).length;
      assert.ok(activeCount >= Math.min(variants, 2), 'multiple handler variants executed: ' + JSON.stringify(stats.variantHits));
    }
  });
}

test('variants=8 reaches all 8 handler variants across nested and single execution, even without opcode randomization', t => {
  for (const randomize of [true, false]) {
    const { native, built } = buildBundle(t, {
      'vm.isa.handlerVariants': 8,
      'vm.isa.opcodeRandomization': randomize,
      'vm.nested.enabled': true
    });
    class Box {}
    for (let i = 0; i < 8; i++) {
      assert.equal(built.ops(i + 1, 3, { k: i }, Box), native.ops(i + 1, 3, { k: i }, Box));
    }
    const stats = built.__sah.executionStats();
    assert.equal(stats.handlerVariants, 8);
    assert.ok(stats.variantHits.every(n => n > 0),
      'all 8 variants executed (randomize=' + randomize + '): ' + JSON.stringify(stats.variantHits));
  }
});

test('tampering with meta.vmap triggers vmIntegrity verification', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm-vmap-tamper-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = path.join(root, 'dist');
  const output = path.join(root, 'out');
  fs.mkdirSync(input);
  fs.writeFileSync(path.join(input, 'app.js'), 'globalThis.calc = function calc(x) { return x * 5 + 1; };');
  pack({
    input, output,
    config: {
      strength: 'max',
      overrides: {
        'vm.isa.handlerVariants': 8,
        'vm.nested.enabled': false,
        'defense.vmSelfDefense.integrity.checkInterval': 0
      }
    }
  });
  const rt = fs.readFileSync(path.join(output, 'sah-runtime.js'), 'utf8');
  const app = fs.readFileSync(path.join(output, 'app.js'), 'utf8');
  const ctx = vm.createContext({ TextEncoder, TextDecoder, atob, btoa });
  vm.runInContext(rt, ctx);
  vm.runInContext(app, ctx);
  assert.equal(ctx.calc(4), 21);
  // Compile a fresh definition with vmap and register directly to tamper its vmap reference.
  const compiled = compileSource('function probe(x) { return x + 9; }', { handlerVariants: 8, nestedVM: false });
  const def = compiled.definitions[0];
  ctx.__sah.define(999, def);
  assert.equal(ctx.__sah.exec(999, [3], null), 12);
  def.vmap[0] = (def.vmap[0] + 1) % 8;
  const tampered = ctx.__sah.exec(999, [3], null);
  assert.notEqual(tampered, 12);
  assert.equal(ctx.__sahDefense.state.hits.vmIntegrity, true);
});
