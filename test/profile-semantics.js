'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const vm = require('node:vm');
const { pack } = require('..');
const fixed = require('./language-fixtures');

// Only the function under test is built. Each observation runs in its own
// realm so that getters, Promise jobs and mutations cannot leak across cases.
function example(name, fn, observe, expected, throws) {
  const expression = typeof observe === 'string' ? observe : '(' + observe.toString() + ')()';
  return { name, source: fn.toString(), cases: [[expression, expected, throws]] };
}

const reads = 'subject([]).map(read => read())';
const extra = [
  example('loop-index', function discounts(prices) {
    const reads = [];
    for (let i = 0; i < prices.length; i++) reads.push(() => prices[i] - i);
    return reads.map(read => read());
  }, 'subject([10, 20, 30])', [10, 19, 28]),
  example('loop-index-inner', function indexes(reads) {
    for (let i = 0; i < 3; i++) reads.push(function read() { return i; });
    return reads;
  }, reads, [0, 1, 2]),
  example('loop-skip', function stored(reads) {
    for (let i = 0; i < 4; i++) {
      if (i === 1) continue;
      reads.push(function read() { return i++; });
    }
    return reads;
  }, 'subject([]).map(read => [read(), read()])', [[0, 1], [2, 3], [3, 4]]),
  example('loop-var', function shared(reads) {
    for (var i = 0; i < 3; i++) reads.push(function read() { return i; });
    return reads;
  }, reads, [3, 3, 3]),
  example('loop-body', function rows(reads) {
    for (let i = 0; i < 3; i++) {
      const fee = i + 1;
      reads.push(function read() { return fee; });
    }
    return reads;
  }, reads, [1, 2, 3]),
  example('loop-while', function rows(reads) {
    let n = 3;
    while (n > 0) {
      let fee = n--;
      reads.push(function read() { return fee; });
    }
    return reads;
  }, reads, [3, 2, 1]),
  example('loop-catch', function errors(reads) {
    for (let i = 1; i < 4; i++) {
      try { throw i; }
      catch (error) { reads.push(function read() { return error; }); }
    }
    return reads;
  }, reads, [1, 2, 3]),
  example('loop-initializer', function init(list) {
    for (let i = 0, read = function first() { return i; }; i < 3; i++) list.push(read);
    return list;
  }, reads, [0, 0, 0]),
  example('method', function invoice(cart, arg) { return cart.add(arg()); }, () => {
    const cart = { base: 10, add(n) { return this.base + n; } };
    return subject(cart, () => { cart.add = () => 99; return 5; });
  }, 15),
  example('finally', function settle(log) {
    try { throw new RangeError('invalid'); }
    catch (e) { return e.name; }
    finally { log.push('closed'); }
  }, () => {
    const log = [];
    return [subject(log), log];
  }, ['RangeError', ['closed']]),
  example('getter', function update(obj, key, rhs) { obj[key()] += rhs(); }, () => {
    const log = [];
    subject({
      get stock() { log.push('get'); return 4; },
      set stock(n) { log.push(n); }
    }, () => { log.push('key'); return 'stock'; }, () => { log.push('rhs'); return 3; });
    return log;
  }, ['key', 'get', 'rhs', 7]),
  example('async-order', async function order(log) {
    log.push('start');
    await 0;
    log.push('resume');
    return log;
  }, async () => {
    const log = [];
    const p = subject(log);
    Promise.resolve().then(() => log.push('queued'));
    await p;
    log.push('done');
    return log;
  }, ['start', 'resume', 'queued', 'done']),
  example('async-gen', async function* prices(p) {
    const n = await p;
    yield n + 2;
    return yield* [n];
  }, async () => {
    const it = subject(Promise.resolve(7));
    return [await it.next(), await it.next(), await it.next()];
  }, [{ value: 9, done: false }, { value: 7, done: false }, { value: undefined, done: true }]),
  example('iterator', function first(xs) { for (const x of xs) return x; }, () => {
    const log = [];
    function* prices() { try { yield 2; yield 3; } finally { log.push('closed'); } }
    return [subject(prices()), log];
  }, [2, ['closed']]),
  example('bigint', function power(x, y) { return x ** y; }, 'subject(3n, 31n)', 617673396283947n),
  example('unary', function positive(x) { return +x; }, 'subject(5n)', undefined, 'TypeError'),
  example('update', function next(x) { const before = x++; return [before, x]; }, 'subject(2n)', [2n, 3n]),
  example('lexical-this', function applyTax() {
    const read = () => this.tax;
    return read();
  }, 'subject.call({ tax: 6 })', 6),
  example('default-length', function shipping(qty = 3, price = 4) {
    return qty * price;
  }, '[subject.length, subject(), subject(undefined, 8)]', [0, 12, 24]),
  example('rest-length', function total(a, ...b) {
    return a + b.length;
  }, '[subject.length, subject(3, 4, 5, 6)]', [1, 6]),
  example('strict-this', function owner() {
    'use strict';
    return this === undefined;
  }, 'subject()', true),
  example('async-reject', async function read(p) {
    try { return await p; } catch (e) { return e; }
  }, async () => {
    const reason = {};
    return (await subject(Promise.reject(reason))) === reason;
  }, true),
  example('receiver', function method(book, key, arg) { return book[key()](arg()); }, () => {
    const log = [];
    const book = {
      n: 7,
      get add() { log.push('get'); return function (x) { return x + this.n; }; }
    };
    const value = subject(book, () => { log.push('key'); return 'add'; }, () => { log.push('arg'); return 2; });
    return [value, log];
  }, [9, ['key', 'get', 'arg']]),
  example('object-param', function billing({ price }, qty, fee) {
    return price * qty + fee;
  }, 'subject({ price: 3 }, 4, 1)', 13),
  example('array-param', function chart([x, y], scale = 3) {
    return [x * scale, y * scale];
  }, 'subject([2, 5], 4)', [8, 20]),
  example('arrow-rest', (a, ...items) => a + items.length,
    '[subject.length, subject(1, 4, 5)]', [1, 3]),
  example('arrow-default', (qty = 3, price = 2) => qty * price,
    '[subject.length, subject(1, 4)]', [0, 4]),
  example('surplus-args', function price(x) {
    var y;
    return [x, y];
  }, 'subject(4, 12)', [4, undefined]),
  example('inner-strict', function invoice() {
    return function owner() { 'use strict'; return this === undefined; };
  }, 'subject()()', true),
  example('arrow-detached', function tax() {
    return () => this.value;
  }, 'subject.call({ value: 9 }).call({ value: 3 })', 9),
  example('inner-regular', function invoice() {
    return function owner() { return this === globalThis; };
  }, 'subject()()', true),
  example('for-multi', function budget(out) {
    for (let i = 0, j = 1; i < 3; i++, j += 2) {
      out.push(function () { return i + j; });
    }
    return out;
  }, reads, [1, 4, 7]),
  example('for-shared', function list(out) {
    for (let i = 0; i < 3; i++) out.push([() => i, () => ++i]);
    return out;
  }, 'subject([]).map(([get, inc]) => [get(), inc(), get()])', [[0, 1, 1], [1, 2, 2], [2, 3, 3]])
];

function script(dir, file) {
  return new vm.Script(fs.readFileSync(path.join(dir, file), 'utf8'), { filename: file });
}

async function observe(scripts, expression) {
  const ctx = vm.createContext({ TextEncoder, TextDecoder, atob, btoa });
  for (const s of scripts) s.runInContext(ctx, { timeout: 5000 });
  let value;
  try { value = await expression.runInContext(ctx, { timeout: 5000 }); }
  catch (error) { return { throws: error.name }; }
  return { value: structuredClone(value) };
}

for (const strength of ['off', 'basic', 'standard', 'strong', 'max']) {
  test(strength + ' matches native JS across the language and business fixtures', { timeout: 60000 }, async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm-profiles-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const input = path.join(dir, 'dist'), output = path.join(dir, 'out');
    fs.mkdirSync(input);
    const fixtures = fixed.concat(extra);
    for (const { name, source } of fixtures) {
      fs.writeFileSync(path.join(input, name + '.js'), 'globalThis.subject = ' + source + ';\n');
    }
    const { generated } = pack({ input, output, config: { strength }, strict: true });
    const helpers = generated.filter(file => file.endsWith('.js')).map(file => script(output, file));
    const mismatches = [];
    let compared = 0;
    for (const { name, cases } of fixtures) {
      const file = name + '.js';
      const raw = script(input, file);
      const built = script(output, file);
      for (const [expr, value, throws] of cases) {
        const expression = new vm.Script(expr);
        const expected = await observe([raw], expression);
        assert.deepEqual(expected, throws ? { throws } : { value }, name + ' native reference');
        const actual = await observe([...helpers, built], expression);
        compared++;
        if (!isDeepStrictEqual(actual, expected)) mismatches.push({ name, expr, expected, actual });
      }
    }
    t.diagnostic((compared - mismatches.length) + '/' + compared + ' inputs matched');
    assert.deepEqual(mismatches, []);
  });
}
