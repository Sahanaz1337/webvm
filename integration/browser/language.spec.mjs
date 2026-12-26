import { expect, test } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pack } from '../../src/packer/index.js';
import fixtures from '../../test/language-fixtures.js';

const groups = [
  {
    title: 'prefix, postfix and assignment expression values',
    sources: {
      previous: 'function previous(n) { return n++; }',
      following: 'function following(n) { return ++n; }',
      increase: 'function increase(n) { return n += 4; }'
    },
    cases: [
      ['previous', [4], 4],
      ['following', [4], 5],
      ['increase', [4], 8],
      ['previous', ['7'], 7],
      ['following', ['7'], 8],
      ['previous', [-0], -0],
      ['following', [], NaN],
      ['increase', ['7'], '74']
    ]
  },
  {
    title: 'bare return, fall-through and missing arguments',
    sources: {
      positive: 'function positive(n) { if (n > 0) return n; }',
      nonnegative: 'function nonnegative(n) { if (n < 0) return; return n; }',
      discard: 'function discard(n) { n++; n += 4; }',
      second: 'function second(a, b) { return b; }',
      sum: 'function sum(a, b) { return a + b; }'
    },
    cases: [
      ['positive', [-1], undefined],
      ['positive', [2], 2],
      ['nonnegative', [-1], undefined],
      ['nonnegative', [0], 0],
      ['discard', [3], undefined],
      ['second', [1], undefined],
      ['second', [1, 0], 0],
      ['second', [1, -0], -0],
      ['sum', [4], NaN],
      ['sum', [4, 0], 4]
    ]
  }
];

async function evaluateFiles(page, folder, files, cases) {
  for (const file of files) await page.addScriptTag({ path: path.join(folder, file) });
  return page.evaluate(inputs => inputs.map(([name, args]) => globalThis[name](...args)), cases);
}

for (const { title, sources, cases } of groups) {
  test('max / ' + title, async ({ page, context }) => {
    const root = mkdtempSync(path.join(tmpdir(), 'webvm-browser-language-'));
    try {
      const input = path.join(root, 'dist');
      const output = path.join(root, 'out');
      mkdirSync(input);
      const files = Object.entries(sources).map(([name, source]) => {
        const file = name + '.js';
        writeFileSync(path.join(input, file), 'globalThis.' + name + ' = ' + source + ';\n');
        return file;
      });
      const result = pack({ input, output, config: { strength: 'max' }, strict: true });
      expect(result.virtualized).toBe(files.length);
      expect(result.coverage.nested).toBe(files.length);

      // Separate pages prevent globals from a native script masking a missing built export.
      const nativePage = await context.newPage();
      const errors = [];
      for (const target of [nativePage, page]) target.on('pageerror', error => errors.push(error.message));
      const expected = await evaluateFiles(nativePage, input, files, cases);
      const actual = await evaluateFiles(page, output, ['sah-runtime.js', ...files], cases);
      expect(errors).toEqual([]);
      for (const [i, [name, , value]] of cases.entries()) {
        // SameValue comparison distinguishes -0, +0, NaN and undefined.
        expect(expected[i], name + ' native case ' + i).toBe(value);
        expect(actual[i], name + ' built case ' + i).toBe(expected[i]);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

async function observeSamples(page, folder, files) {
  await page.evaluate(() => { globalThis.samples = {}; });
  for (const file of files) await page.addScriptTag({ path: path.join(folder, file) });
  return page.evaluate(async () => {
    const { invoice, account, quote, validate, peak, subtotal, lookup } = globalThis.samples;
    function thrownName(fn) {
      try { fn(); } catch (error) { return error.name; }
      return null;
    }
    const add = account(10);
    const other = account(50);
    const order = [];
    const quoted = quote(Promise.resolve(1)).then(value => { order.push(value); });
    const markers = Promise.resolve()
      .then(() => { order.push('m1'); })
      .then(() => { order.push('m2'); })
      .then(() => { order.push('m3'); });
    await Promise.all([quoted, markers]);
    const item = {};
    const orderLine = Object.create({ quantity: item });
    return {
      invoice: [invoice({ price: 20, qty: 4, discount: 2 }), thrownName(() => invoice(null))],
      account: [add(3), other(4), add(-5), other(0)],
      add: [add.name, add.length],
      quote: order,
      validate: [thrownName(() => validate(-1)), Object.is(validate(-0), -0)],
      peak: [peak(new Set([3, 5, 3])), peak([]), thrownName(() => peak(null))],
      subtotal: [subtotal(8), subtotal('8')],
      lookup: [lookup({ quantity: 6 }), lookup(orderLine) === item]
    };
  });
}

test('max / observable values, function metadata and microtask order', async ({ page, context }, testInfo) => {
  const root = mkdtempSync(path.join(tmpdir(), 'webvm-browser-observable-'));
  try {
    const input = path.join(root, 'dist');
    const output = path.join(root, 'out');
    mkdirSync(input);
    const sampleNames = {
      invoice: 'invoice', 'mutable-closure': 'account', async: 'quote', exception: 'validate',
      spread: 'peak', 'direct-eval': 'subtotal', with: 'lookup'
    };
    const files = Object.entries(sampleNames).map(([name, key]) => {
      const file = name + '.js';
      const fixture = fixtures.find(f => f.name === name);
      expect(fixture, name).toBeDefined();
      writeFileSync(path.join(input, file), 'globalThis.samples.' + key + ' = ' + fixture.source + ';\n');
      return file;
    });
    const result = pack({ input, output, config: { strength: 'max' }, strict: true });
    testInfo.annotations.push({
      type: 'coverage',
      description: result.coverage.functions.map(fn => fn.name + '=' + fn.status).join(', ')
    });
    expect(result.coverage.total).toBe(8);
    expect(result.coverage.skipped).toBe(0);
    expect(result.coverage.functions.map(fn => fn.name).sort()).toEqual([...Object.values(sampleNames), 'add'].sort());
    expect(result.virtualized).toBe(8);
    expect(result.coverage.nested).toBe(8);
    expect(result.coverage.fallback).toBe(0);
    expect(result.coverage.functions.filter(fn => fn.nativeScope).map(fn => fn.nativeScope).sort())
      .toEqual(['direct_eval', 'with']);

    const nativePage = await context.newPage();
    const errors = [];
    for (const target of [nativePage, page]) target.on('pageerror', error => errors.push(error.message));
    const expected = await observeSamples(nativePage, input, files);
    const actual = await observeSamples(page, output, ['sah-runtime.js', ...files]);
    expect(errors).toEqual([]);
    // Only error classes are portable across browser engines.
    expect(expected).toEqual({
      invoice: [78, 'TypeError'], account: [13, 54, 8, 54], add: ['add', 1],
      quote: ['m1', 5, 'm2', 'm3'], validate: ['RangeError', true],
      peak: [5, -Infinity, 'TypeError'], subtotal: [10, '82'], lookup: [6, true]
    });
    expect(actual).toEqual(expected);
    const stats = await page.evaluate(() => globalThis.__sah.executionStats());
    const inner = Object.values(stats.nested);
    expect(inner.map(item => item.name).sort()).toEqual([...Object.values(sampleNames), 'add'].sort());
    expect(inner.every(item => item.calls > 0 && item.steps > item.calls)).toBe(true);
    expect(inner.find(item => item.name === 'subtotal').nativeScopeCalls).toBe(2);
    expect(inner.find(item => item.name === 'lookup').nativeScopeCalls).toBe(0);
    expect(stats.enginePoolSize).toBe(8);
    expect(stats.calls.every(count => count > 0)).toBe(true);
    expect(stats.busy).toBe(0);
    expect(stats.fusedPairs).toBeGreaterThan(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('max / numeric updates, receiver evaluation order and constructor calls', async ({ page, context }) => {
  const root = mkdtempSync(path.join(tmpdir(), 'webvm-browser-calls-'));
  try {
    const input = path.join(root, 'dist');
    const output = path.join(root, 'out');
    mkdirSync(input);
    writeFileSync(path.join(input, 'calls.js'), [
      'globalThis.prevValue = function prevValue(n) { return n++; };',
      'globalThis.nextValue = function nextValue(n) { return ++n; };',
      'globalThis.readItem = function readItem(o, arg) { return o.load(arg()); };',
      'globalThis.createItem = function createItem(C, value) { return new C(value); };'
    ].join('\n'));
    const result = pack({ input, output, config: { strength: 'max' }, strict: true });
    expect(result.coverage.fallback).toBe(0);
    expect(result.virtualized).toBe(4);

    async function observe(target, folder) {
      await target.addScriptTag({ path: path.join(folder, 'calls.js') });
      return target.evaluate(() => {
        const log = [];
        const owner = {
          get load() {
            log.push('get');
            return function (value) { log.push(this === owner ? 'owner' : 'lost'); return value; };
          }
        };
        const item = globalThis.readItem(owner, () => {
          log.push('argument');
          Object.defineProperty(owner, 'load', { value: () => -1 });
          return 9;
        });
        class Item { constructor(value) { this.value = value; } }
        const created = globalThis.createItem(Item, item);
        const boxed = { [Symbol.toPrimitive](hint) { log.push(hint); return 4n; } };
        const before = globalThis.prevValue(boxed);
        return [typeof before, String(before), globalThis.nextValue('7'), created instanceof Item, created.value, log];
      });
    }
    const original = await context.newPage();
    const expected = await observe(original, input);
    expect(expected).toEqual(['bigint', '4', 8, true, 9, ['get', 'argument', 'owner', 'number']]);
    await page.addScriptTag({ path: path.join(output, 'sah-runtime.js') });
    expect(await observe(page, output)).toEqual(expected);
    const stats = await page.evaluate(() => globalThis.__sah.executionStats());
    expect(stats.handlerVariants).toBe(8);
    expect(stats.variantHits.length).toBe(8);
    expect(stats.variantHits.every(count => count > 0)).toBe(true);
    expect(stats.callHandlers.plain[1]).toBeGreaterThan(0);
    expect(stats.callHandlers.method[2]).toBeGreaterThan(0);
    expect(stats.callHandlers.construct[2]).toBeGreaterThan(0);
    const defense = await page.evaluate(() => globalThis.__sahDefense.snapshot());
    expect(defense.response).toBe('decoy');
    expect(defense.workflowDisruption.enabled).toBe(true);
    expect(defense.workflowDisruption.mode).toBe('disrupt');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('max / all original fixtures execute inner instructions and match native JS', async ({ page, context }) => {
  const root = mkdtempSync(path.join(tmpdir(), 'webvm-browser-matrix-'));
  try {
    const input = path.join(root, 'dist');
    const output = path.join(root, 'out');
    mkdirSync(input);
    for (const item of fixtures) {
      writeFileSync(path.join(input, item.name + '.js'), 'globalThis.subject = ' + item.source + ';\r\n');
    }
    const { coverage } = pack({ input, output, config: { strength: 'max' }, strict: true });
    expect([coverage.total, coverage.nested, coverage.single, coverage.fallback, coverage.skipped])
      .toEqual([17, 17, 0, 0, 0]);
    const nativePage = await context.newPage();
    await page.addScriptTag({ path: path.join(output, 'sah-runtime.js') });

    // Each expression is a checked-in test case, identical to the Node suite.
    async function observe(target, folder, fixture) {
      await target.evaluate(() => { delete globalThis.subject; });
      await target.addScriptTag({ path: path.join(folder, fixture.name + '.js') });
      return target.evaluate(async expressions => {
        const results = [];
        for (const expression of expressions) {
          try { results.push({ value: await eval(expression) }); }
          catch (error) { results.push({ throws: error.name }); }
        }
        return results;
      }, fixture.cases.map(([expression]) => expression));
    }

    let compared = 0;
    for (const fixture of fixtures) {
      const expected = await observe(nativePage, input, fixture);
      const actual = await observe(page, output, fixture);
      for (const [i, [, value, throws]] of fixture.cases.entries()) {
        const label = fixture.name + ' input ' + i;
        expect(expected[i], label).toEqual(throws ? { throws } : { value });
        expect(actual[i], label).toEqual(expected[i]);
        compared++;
      }
    }
    const stats = await page.evaluate(() => Object.values(globalThis.__sah.executionStats().nested));
    expect(compared).toBe(38);
    expect(stats.map(entry => entry.name).sort()).toEqual(coverage.functions.map(fn => fn.name).sort());
    expect(stats.every(entry => entry.steps > entry.calls && entry.calls > 0)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('numeric operators, suspended calls and iterator cleanup match native JS', async ({ page, context }) => {
  const root = mkdtempSync(path.join(tmpdir(), 'webvm-browser-operators-'));
  try {
    const input = path.join(root, 'dist');
    const output = path.join(root, 'out');
    mkdirSync(input);
    writeFileSync(path.join(input, 'operations.js'), [
      'function power(x, y) { return x ** y; }',
      'function positive(x) { return +x; }',
      'async function quote(p) { const x = await p; return x + 4; }',
      'function* relay(xs) { return yield* xs; }',
      'async function* prices(p) { const n = await p; yield n + 2; return yield* [n]; }',
      'function take(xs) { for (const x of xs) return x; }',
      'function collect(xs) { const out = []; for (const x of xs) out.push(function read(){return x;}); return out; }'
    ].join('\n'));
    const config = { strength: 'off', overrides: {
      'vm.enabled': true, 'vm.coverage': 1, 'vm.scoreThreshold': 0,
      'vm.nested.enabled': true, 'vm.isa.superOps': true, 'defense.enabled': false, 'detectors.mode': 'off'
    } };
    const summary = pack({ input, output, config, strict: true, failOnFallback: true });
    expect(summary.virtualized).toBe(8);
    async function observe(target, folder) {
      await target.addScriptTag({ path: path.join(folder, 'operations.js') });
      return target.evaluate(async () => {
        const log = [];
        function* items() {
          try { yield 5; yield 10; }
          finally { log.push('closed'); }
        }
        const it = globalThis.relay(items());
        const steps = [it.next().value, it.return(8).value, globalThis.take(items())];
        let error;
        try { globalThis.positive(1n); } catch (e) { error = e.name; }
        let finish;
        const left = globalThis.quote(new Promise(resolve => { finish = resolve; }));
        const right = await globalThis.quote(6);
        finish(1);
        const prices = globalThis.prices(Promise.resolve(7));
        const sequence = [(await prices.next()).value, (await prices.next()).value, (await prices.next()).done];
        return {
          steps, log, error, sequence, amounts: [await left, right],
          big: String(globalThis.power(3n, 4n)),
          bindings: globalThis.collect([1, 2, 3]).map(read => read())
        };
      });
    }
    const native = await context.newPage();
    const expected = await observe(native, input);
    expect(expected).toEqual({
      steps: [5, 8, 5], log: ['closed', 'closed'], error: 'TypeError',
      amounts: [5, 10], big: '81', bindings: [1, 2, 3], sequence: [9, 7, true]
    });
    await page.addScriptTag({ path: path.join(output, 'sah-runtime.js') });
    expect(await observe(page, output)).toEqual(expected);
    const stats = await page.evaluate(() => globalThis.__sah.executionStats());
    expect(stats.suspended).toEqual({ decodedPrograms: 3, cacheHits: 1 });
    expect(stats.busy).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
