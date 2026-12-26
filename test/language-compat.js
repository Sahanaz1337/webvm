'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pack } = require('..');

const fixtures = require('./language-fixtures');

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
  assert.deepEqual({ nested, single, fallback }, { nested: 17, single: 0, fallback: 0 });
  const expectedFiles = fixtures.map(f => f.name + '.js').concat('mutable-closure.js');
  assert.deepEqual(functions.map(f => f.file).sort(), expectedFiles.sort());
  assert.deepEqual([...dynamicScopeFiles].sort(), ['direct-eval.js', 'with.js']);
  const boundaries = Object.fromEntries(functions.filter(f => f.nativeScope).map(f => [f.name, f.nativeScope]));
  assert.deepEqual(boundaries, { subtotal: 'direct_eval', lookup: 'with' });
  const executed = [];
  const runtime = new vm.Script(fs.readFileSync(path.join(output, 'sah-runtime.js'), 'utf8'));
  for (const fixture of fixtures) {
    await t.test(fixture.name, async () => {
      const file = fixture.name + '.js';
      const raw = fs.readFileSync(path.join(input, file), 'utf8');
      const generated = fs.readFileSync(path.join(output, file), 'utf8');
      assert.notEqual(generated, raw);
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
      const seen = Object.values(built.__sah.executionStats().nested);
      const names = functions.filter(f => f.file === file).map(f => f.name);
      assert.deepEqual(seen.map(f => f.name).sort(), names.sort());
      for (const item of seen) {
        assert.ok(item.calls > 0 && item.steps > item.calls, 'inner interpreter must actually execute');
        if (item.name === 'subtotal') assert.equal(item.nativeScopeCalls, item.calls);
        executed.push(item.name);
      }
    });
  }
  assert.equal(new Set(executed).size, total);
  t.diagnostic(JSON.stringify({ files: fixtures.length, cases, compared, matched, total, nested, single, fallback, skipped,
    executed: executed.length, boundaries }));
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
