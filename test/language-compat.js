'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pack } = require('..');

// Each fixture goes through the normal max build as a separate application file.
// Every input is evaluated in both realms. Avoid JSON round trips, which would
// collapse NaN, infinities, signed zero and undefined into misleading results.
const fixtures = [
  {
    name: 'division',
    source: 'function divide(a,b) { return a / b; }',
    cases: [
      ['subject(15,4)', 3.75], ['subject(0,0)', NaN], ['subject(1,0)', Infinity],
      ['subject(1,-0)', -Infinity], ['subject(-0,2)', -0], ['subject(0,-2)', -0],
      ['subject(Number.MIN_VALUE,2)', 0], ['subject(Number.MAX_VALUE,0.5)', Infinity]
    ]
  },
  {
    name: 'branch',
    source: 'function clamp(x,low,high) { if(x < low)return low; if(x > high)return high; return x; }',
    cases: [
      ['subject(-1,0,9)', 0], ['subject(8,0,9)', 8], ['subject(11,0,9)', 9],
      ['subject(NaN,0,9)', NaN], ['subject(-0,0,9)', -0]
    ]
  },
  {
    name: 'for-loop',
    source: 'function total(n) { let s=0; for(let i=0;i<n;i++) { if(i%2===0) s+=i; } return s; }',
    cases: [['subject(0)', 0], ['subject(10)', 20], ['subject(11)', 30]]
  },
  {
    name: 'while-loop',
    source: 'function factorial(n) { let result=1; while(n>1) { result*=n; n--; } return result; }',
    cases: [['subject(0)', 1], ['subject(6)', 720]]
  },
  {
    name: 'post-increment',
    source: 'function previous(n) { return n++; }',
    cases: [['subject(4)', 4]]
  },
  {
    name: 'pre-increment',
    source: 'function next(n) { return ++n; }',
    cases: [['subject(4)', 5]]
  },
  {
    name: 'assignment-expression',
    source: 'function increase(n) { return n+=4; }',
    cases: [['subject(4)', 8]]
  },
  {
    name: 'implicit-return',
    source: 'function positive(n) { if(n>0) return n; }',
    cases: [['subject(4)', 4], ['subject(-1)', undefined]]
  },
  {
    name: 'empty-return',
    source: 'function nonnegative(n) { if(n<0) return; return n; }',
    cases: [['subject(0)', 0], ['subject(-1)', undefined]]
  },
  {
    name: 'invoice',
    source: 'function invoice(order) { return order.price*order.qty-order.discount; }',
    cases: [
      ['subject({qty:4,price:20,discount:2})', 78],
      ['subject({qty:0,price:15,discount:0})', 0]
    ]
  },
  {
    name: 'mutable-closure',
    source: 'function account(start) { return function add(delta) { start+=delta; return start; }; }',
    cases: [['const first=subject(10), second=subject(50); [first(3),second(4),first(-5),second(0)]', [13, 54, 8, 54]]]
  },
  {
    name: 'async',
    source: 'async function quote(p) { const amount=await p; return amount+4; }',
    cases: [
      ['subject(Promise.resolve(6))', 10],
      ['subject(Promise.reject(new TypeError("missing price")))', undefined, 'TypeError']
    ]
  },
  {
    name: 'exception',
    source: 'function validate(value) { if(value<0) throw new RangeError("negative"); return value; }',
    cases: [['subject(-1)', undefined, 'RangeError'], ['subject(0)', 0]]
  },
  {
    name: 'spread',
    source: 'function peak(xs) { return Math.max(...xs); }',
    cases: [
      ['subject([2,-7,19])', 19], ['subject([])', -Infinity],
      ['subject(new Set([3,5,3]))', 5], ['subject(null)', undefined, 'TypeError']
    ]
  },
  {
    name: 'direct-eval',
    source: 'function subtotal(price) { const fee=2; return (eval) /* local */ ("price+fee"); }',
    cases: [['subject(8)', 10]]
  },
  {
    name: 'with',
    source: 'function lookup(order) { with (order) { return quantity; } }',
    cases: [['subject({quantity:6})', 6]]
  }
];

function load(source, runtime) {
  const context = vm.createContext({ TextEncoder, TextDecoder, atob, btoa });
  if (runtime) runtime.runInContext(context, { timeout: 5000 });
  vm.runInContext(source, context, { timeout: 5000 });
  return context;
}

async function observe(context, expression) {
  let value;
  try {
    value = await vm.runInContext(expression, context, { timeout: 5000 });
  } catch (error) {
    return { throws: error.name };
  }
  return { value: structuredClone(value) };
}

test('max build matches JavaScript values and exception classes', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm-language-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'dist');
  const output = path.join(dir, 'out');
  fs.mkdirSync(input);
  for (const fixture of fixtures) {
    fs.writeFileSync(path.join(input, fixture.name + '.js'), 'globalThis.subject = ' + fixture.source + ';\r\n');
  }
  const result = pack({ input, output, config: { strength: 'max' } });
  const { total, nested, single, fallback, skipped, functions, dynamicScopeFiles } = result.coverage;
  const cases = fixtures.reduce((sum, f) => sum + f.cases.length, 0);
  let compared = 0, matched = 0;
  assert.equal(total, fixtures.length + 1); // account() also defines add().
  assert.equal(skipped, 0);
  assert.equal(nested + single, result.virtualized);
  assert.equal(total, nested + single + fallback);
  // Count changes need review. A native fallback could otherwise hide a
  // regression by comparing an unmodified function with itself.
  assert.deepEqual({ nested, single, fallback }, { nested: 9, single: 5, fallback: 3 });
  const expectedPaths = {
    nested: ['division', 'branch', 'for-loop', 'while-loop', 'post-increment', 'pre-increment',
      'assignment-expression', 'implicit-return', 'empty-return'],
    single: ['invoice', 'mutable-closure', 'mutable-closure', 'async', 'exception'],
    fallback: ['spread', 'direct-eval', 'with']
  };
  for (const [status, names] of Object.entries(expectedPaths)) {
    const paths = functions.filter(fn => fn.status === status).map(fn => fn.file);
    assert.deepEqual(paths.sort(), names.map(name => name + '.js').sort(), status);
  }
  assert.deepEqual([...dynamicScopeFiles].sort(), ['direct-eval.js', 'with.js']);
  const runtime = new vm.Script(fs.readFileSync(path.join(output, 'sah-runtime.js'), 'utf8'));
  for (const fixture of fixtures) {
    await t.test(fixture.name, async () => {
      const file = fixture.name + '.js';
      const raw = fs.readFileSync(path.join(input, file), 'utf8');
      const generated = fs.readFileSync(path.join(output, file), 'utf8');
      if (dynamicScopeFiles.includes(file)) assert.equal(generated, raw);
      const decisions = functions.filter(fn => fn.file === file).map(fn => fn.reason);
      assert.ok(decisions.length, 'missing source function record for ' + file);
      const native = load(raw);
      const built = load(generated, runtime);
      for (const [expr, value, throws] of fixture.cases) {
        const expected = await observe(native, expr);
        assert.deepEqual(expected, throws ? { throws } : { value }, 'invalid native fixture: ' + expr);
        const actual = await observe(built, expr);
        compared++;
        assert.deepEqual(actual, expected, expr + ' (' + decisions.join(', ') + ')');
        matched++;
      }
    });
  }
  t.diagnostic(JSON.stringify({ files: fixtures.length, cases, compared, matched, total, nested, single, fallback, skipped }));
  assert.equal(compared, cases, 'not all inputs were evaluated');
});

test('a legitimate caller filename cannot replace the result in strong or max', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm-caller-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = path.join(root, 'dist');
  fs.mkdirSync(input);
  fs.writeFileSync(path.join(input, 'preview.js'), 'globalThis.preview = function preview(n) { return n++; };');
  for (const strength of ['strong', 'max']) {
    const output = path.join(root, strength);
    const result = pack({ input, output, config: { strength, vm: { include: ['preview'] } } });
    assert.equal(result.virtualized, 1);
    const runtime = new vm.Script(fs.readFileSync(path.join(output, 'sah-runtime.js'), 'utf8'));
    const script = fs.readFileSync(path.join(output, 'preview.js'), 'utf8');
    const ctx = load(script, runtime);
    const call = filename => vm.runInContext('preview(4)', ctx, { filename, timeout: 5000 });
    assert.equal(call('DebuggerPanel.js'), 4, strength + ' preview');
    assert.equal(ctx.__sahDefense.state.hits.stackFrame, true, 'diagnostic still reported');
    assert.equal(call('Dashboard.js'), 4, strength + ' later call');
  }
});
