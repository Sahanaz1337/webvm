'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { compileSource, hasDynamicScope } = require('../src/compiler');

function inspect(source, opts = {}) {
  const result = compileSource(source, opts);
  const { coverage, definitions, count } = result;
  const { nested, single, fallback, skipped, total, functions } = coverage;
  assert.equal(nested + single + fallback + skipped, total);
  assert.equal(total, functions.length);
  assert.equal(nested, definitions.filter(d => d.nested).length);
  assert.equal(single + nested, count);
  assert.deepEqual(JSON.parse(JSON.stringify(coverage)), coverage);
  assert.equal(result.dynamicScope, hasDynamicScope(source));
  for (const fn of functions) {
    assert.match(fn.reason, /^[a-z_]+$/);
    assert.ok(fn.line >= 1 && fn.column >= 1);
  }
  return result;
}

test('coverage distinguishes actual nested execution, single and unsupported syntax in source order', () => {
  const source = [
    'function add(a, b) { return a + b; }',
    'const item = o => o.id;',
    'async function request(p) { return await p; }',
    'function* values() { yield 1; }',
    'function factory(x) { return function captured() { return x; }; }',
    'function maximum(xs) { return Math.max(...xs); }'
  ].join('\n');
  const { coverage, definitions } = inspect(source, { nestedVM: true });
  assert.deepEqual(coverage.functions.map(f => [f.name, f.status, f.reason]), [
    ['add', 'nested', 'nested_enabled'],
    ['item', 'single', 'nested_unsupported'],
    ['request', 'single', 'async'],
    ['values', 'single', 'generator'],
    ['factory', 'single', 'nested_unsupported'],
    ['captured', 'single', 'upvalue'],
    ['maximum', 'fallback', 'spread']
  ]);
  const item = coverage.functions[1];
  assert.deepEqual([item.line, item.column], [2, 14]);
  assert.match(item.detail, /MemberExpression/);
  assert.ok(definitions.every(d => !('decision' in d) && !('coverage' in d)));
});

test('a single layer by configuration is distinct from a rejected nested candidate', () => {
  const { coverage } = inspect('function twice(x){return x * 2}');
  assert.equal(coverage.functions[0].reason, 'nested_disabled');
  assert.equal(coverage.single, 1);
  assert.equal(coverage.fallback, 0);
});

test('selector rejection is reported separately for each policy', () => {
  const source = 'function a(){return 1} function b(){return 2}';
  for (const [selector, expected] of [
    [{ exclude: ['a'] }, 'selector_exclude'],
    [{ include: ['b'] }, 'selector_include'],
    [{ scoreThreshold: 100 }, 'selector_score'],
    [{ coverage: 0 }, 'selector_coverage']
  ]) {
    const { coverage } = inspect(source, { selector });
    assert.equal(coverage.functions[0].status, 'skipped');
    assert.equal(coverage.functions[0].reason, expected);
    assert.equal(coverage.fallback, 0);
  }
});

test('the result counts emitted closures even if the selector chose only the root', () => {
  const { coverage } = inspect('function owner(x){ return function inner(){return x} }', {
    selector: { include: ['owner'] }, nestedVM: true
  });
  assert.equal(coverage.single, 2);
  assert.equal(coverage.skipped, 0);
  assert.equal(coverage.functions[1].reason, 'upvalue');
});

test('rolled-back closure definitions are not counted as converted', () => {
  const source = 'function make(xs){ function helper(a){return a+1} const bad=()=>Math.max(...xs);return bad() }';
  const { coverage, count } = inspect(source, { nestedVM: true });
  assert.equal(count, 0);
  assert.deepEqual(coverage.functions.map(f => f.reason), ['closure_fallback', 'enclosing_fallback', 'spread']);
  assert.equal(coverage.fallback, 3);
});

test('direct eval keeps lexical bindings and the complete original file', () => {
  const src = [
    'function outside(x) { function inner() { return (eval) /* note */ ("x + 3"); } return inner(); }',
    'function sibling(y){return y + 1}',
    'outside(4) + sibling(5)'
  ].join('\r\n');
  const result = inspect(src, { nestedVM: true, startId: 19 });
  assert.equal(result.code, src);
  assert.equal(result.nextId, 19);
  assert.equal(vm.runInNewContext(result.code), 13);
  assert.deepEqual(result.coverage.functions.map(f => f.reason), ['dynamic_scope', 'direct_eval', 'dynamic_scope']);
});

test('with, top-level dynamic scope and excluded functions retain source bytes', () => {
  const src = 'function read(obj) { with (obj) { return title; } } read({title: "ok"})';
  const result = inspect(src);
  assert.equal(result.code, src);
  assert.equal(result.coverage.functions[0].reason, 'with');
  assert.equal(vm.runInNewContext(result.code), 'ok');
  for (const input of [
    'eval ("1"); function f(){return 2}',
    'with ({ value: 1 }) { value; } function f() { return 2; }',
    'function excluded(){ return eval("2"); } function f(){return 2}'
  ]) {
    const checked = inspect(input, { selector: { exclude: ['excluded'] } });
    assert.equal(checked.code, input);
    assert.equal(checked.dynamicScope, true);
    assert.equal(checked.count, 0);
    assert.equal(checked.coverage.fallback, 1);
    assert.equal(checked.coverage.functions.at(-1).reason, 'dynamic_scope');
  }
  const only = inspect('eval("2")');
  assert.equal(only.dynamicScope, true);
  assert.equal(only.coverage.total, 0);
});

test('comments, text and indirect calls do not trigger the lexical scope rule', () => {
  for (const src of ['// eval(1)', '"with (obj) {}"', 'obj.eval("x")', '(0,eval)("x")', 'eval?.("x")']) {
    assert.equal(hasDynamicScope(src), false, src);
  }
});

test('spread in calls and construction is reported while rest parameters remain supported', () => {
  const source = [
    'function call(f, xs) { return f(...xs); }',
    'function make(C, xs) { return new C(...xs); }',
    'function expand(xs) { return [...xs]; }',
    'function copy(item) { return { ...item }; }',
    'function rest(...xs) { return xs.length; }'
  ].join('\n');
  const { coverage } = inspect(source);
  assert.deepEqual(coverage.functions.map(f => f.reason), ['spread', 'spread', 'spread', 'spread', 'nested_disabled']);
});

test('unhandled private methods stay visible in the denominator', () => {
  const { coverage } = inspect('class Example { #value() { return 2; } }');
  assert.equal(coverage.total, 1);
  assert.equal(coverage.functions[0].reason, 'unsupported_function');
});

test('report exposes the actual selector input for inferred names', () => {
  const { coverage } = inspect('const discount = x => x * 2;', { selector: { include: ['discount'] } });
  const [fn] = coverage.functions;
  assert.equal(fn.name, 'discount');
  assert.equal(fn.selectorName, '(anonymous)');
  assert.equal(fn.reason, 'selector_include');
});

test('unsupported private methods respect deliberate zero selection', () => {
  const { coverage } = inspect('class Fee { #amount(){return 2;} }', { selector: { coverage: 0 } });
  assert.equal(coverage.fallback, 0);
  assert.equal(coverage.skipped, 1);
  assert.equal(coverage.functions[0].reason, 'selector_coverage');
});
