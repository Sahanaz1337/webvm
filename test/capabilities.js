'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { pack, planBuild, verifyManifest } = require('../src/packer');
const { runBuild } = require('../src/plugins/build');
const { resolveProjectConfig, optionScopes, flatten } = require('../src/config/resolve');
const { editorSchema } = require('../src/config/editor-schema');
const { options } = require('../src/config/validate');
const { presets } = require('../root/sahanaz1337/sah.profiles.json');
const cli = require.resolve('../bin/sah-pack');
const full = require('../root/sahanaz1337/sah.config.full.json');

function project(t, sources, config = { strength: 'max' }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm scope '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = path.join(root, 'dist');
  const output = path.join(root, 'dist-protected');
  fs.mkdirSync(input);
  for (const [name, source] of Object.entries(sources)) fs.writeFileSync(path.join(input, name), source);
  fs.writeFileSync(path.join(root, 'sah.config.json'), JSON.stringify(config));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' });
  return { root, input, output, config, run };
}

test('each current field has a declared consumer, and every preset omits all retired settings', () => {
  const scopes = optionScopes();
  assert.deepEqual(Object.keys(scopes).sort(),
    ['browser', 'build', 'legacy', 'metadata', 'project', 'server', 'shared']);
  assert.equal(Object.values(scopes).flat().length, options.size);
  assert.deepEqual(Object.keys(flatten(full)).filter(p => p !== '$schema').sort(),
    [...options.keys()].filter(p => !scopes.legacy.includes(p)).sort());
  for (const [strength, preset] of Object.entries(presets)) {
    for (const key of Object.keys(preset)) {
      assert.ok(options.has(key), key);
      assert.ok(!scopes.legacy.includes(key), key);
    }
    const { resolved, diagnostics } = resolveProjectConfig({ strength });
    assert.deepEqual(diagnostics, []);
    const actual = flatten(resolved);
    for (const k of scopes.legacy) assert.equal(Object.hasOwn(actual, k), false, k);
  }
  for (const k of ['vm.isa.metamorphic',
    'vm.isa.keyedDispatch', 'vm.isa.threadedDispatch',
    'vm.registers.indexXor', 'vm.registers.valueXor', 'shell.chunkEncryption.enabled',
    'shell.nestedVm.enabled', 'vm.nested.threshold', 'vm.bytecodeEncryption.enabled']) {
    assert.ok(scopes.legacy.includes(k), k);
  }
  assert.ok(scopes.build.includes('vm.nested.enabled'));
  assert.ok(scopes.browser.includes('defense.vmSelfDefense.workflowDisruption.enabled'));
  assert.ok(scopes.browser.includes('defense.vmSelfDefense.workflowDisruption.mode'));
  assert.ok(scopes.server.includes('defense.virtualDebug.antiLLM.requireRuntimeProof'));
});

test('execution pool and instruction fusion are bounded build settings with max-only presets', () => {
  const pool = 'vm.isa.enginePoolSize';
  const fusion = 'vm.isa.superOps';
  const { build } = optionScopes();
  assert.ok(build.includes(pool) && build.includes(fusion));
  for (const [strength, preset] of Object.entries(presets)) {
    const max = strength === 'max';
    assert.equal(Object.hasOwn(preset, pool), max);
    assert.equal(Object.hasOwn(preset, fusion), max);
    const { resolved, diagnostics } = resolveProjectConfig({ ...full, strength });
    assert.deepEqual(diagnostics, []);
    assert.equal(resolved.vm.isa.enginePoolSize, max ? 8 : 1);
    assert.equal(resolved.vm.isa.superOps, max);
  }
  for (const size of [1, 5, 32]) {
    const cfg = { strength: 'max', overrides: { [pool]: size, [fusion]: false } };
    const result = resolveProjectConfig(cfg);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.resolved.vm.isa.enginePoolSize, size);
    assert.equal(result.resolved.vm.isa.superOps, false);
    assert.deepEqual(resolveProjectConfig(result.resolved), result);
  }
  for (const value of [0, 33, 1.5, '8', true]) {
    assert.throws(() => resolveProjectConfig({ vm: { isa: { enginePoolSize: value } } }), /enginePoolSize/);
  }
  assert.throws(() => resolveProjectConfig({ overrides: { [fusion]: 'false' } }), /superOps/);
});

test('handler variants, global defense response and workflow disruption modes resolve and validate', () => {
  const paths = 'vm.isa.handlerVariants';
  const response = 'defense.response';
  const wfEnabled = 'defense.vmSelfDefense.workflowDisruption.enabled';
  const wfMode = 'defense.vmSelfDefense.workflowDisruption.mode';
  const wfCycles = 'defense.vmSelfDefense.workflowDisruption.decoyCycles';
  const { build, browser } = optionScopes();
  assert.ok(build.includes(paths));
  assert.ok(browser.includes(response));
  assert.ok(browser.includes(wfEnabled));
  assert.ok(browser.includes(wfMode));
  assert.ok(browser.includes(wfCycles));
  const expectedWfMode = { off: 'decoy', basic: 'report', standard: 'decoy', strong: 'disrupt', max: 'disrupt' };
  for (const [strength, preset] of Object.entries(presets)) {
    const max = strength === 'max';
    assert.equal(Object.hasOwn(preset, paths), max);
    assert.equal(Object.hasOwn(preset, response), max);
    const { resolved, diagnostics } = resolveProjectConfig({ ...full, strength });
    assert.deepEqual(diagnostics, []);
    assert.equal(resolved.vm.isa.handlerVariants, max ? 8 : 1);
    assert.equal(resolved.defense.response, max ? 'decoy' : 'perCheck');
    assert.equal(resolved.defense.vmSelfDefense.workflowDisruption.enabled, true);
    assert.equal(resolved.defense.vmSelfDefense.workflowDisruption.mode, expectedWfMode[strength]);
  }
  for (const count of [1, 3, 8]) {
    const overrides = { [paths]: count, [response]: 'perCheck', [wfMode]: 'decoy' };
    const { resolved } = resolveProjectConfig({ strength: 'max', overrides });
    assert.equal(resolved.vm.isa.handlerVariants, count);
    assert.equal(resolved.defense.response, 'perCheck');
    assert.equal(resolved.defense.vmSelfDefense.workflowDisruption.mode, 'decoy');
  }
  for (const value of [0, 9, 2.5, '4', false]) {
    assert.throws(() => resolveProjectConfig({ overrides: { [paths]: value } }), /handlerVariants/);
  }
  for (const value of [-1, 9, 1.5, '2']) {
    assert.throws(() => resolveProjectConfig({ overrides: { [wfCycles]: value } }), /decoyCycles/);
  }
  assert.throws(() => resolveProjectConfig({ defense: { response: 'other' } }), /defense.response/);
  assert.throws(() => resolveProjectConfig({ overrides: { [wfMode]: 'warn' } }), /workflowDisruption\.mode/);
});

test('all global defense response modes and workflow disruption modes resolve cleanly without alias downgrades', () => {
  const path = 'defense.response';
  for (const response of ['perCheck', 'report', 'warn', 'decoy', 'disrupt', 'deny']) {
    for (const config of [{ defense: { response } }, { overrides: { [path]: response } }]) {
      const { resolved, diagnostics } = resolveProjectConfig(config);
      assert.equal(resolved.defense.response, response);
      assert.deepEqual(diagnostics, []);
      assert.deepEqual(resolveProjectConfig(resolved), { resolved, diagnostics: [] });
    }
  }
  const { resolved } = resolveProjectConfig({ defense: { response: 'decoy' }, overrides: { [path]: 'warn' } });
  assert.equal(resolved.defense.response, 'warn');
  for (const mode of ['report', 'decoy', 'disrupt', 'deny']) {
    const res = resolveProjectConfig({ defense: { vmSelfDefense: { workflowDisruption: { mode } } } });
    assert.deepEqual(res.diagnostics, []);
    assert.equal(res.resolved.defense.vmSelfDefense.workflowDisruption.mode, mode);
  }
});

test('retired fields are marked in all editor schemas, not initialized as active defaults', () => {
  for (const locale of ['Eng', 'ZH_CN', 'TW_ZH']) {
    const schema = editorSchema(locale);
    for (const key of optionScopes().legacy) {
      const node = key.split('.').reduce((obj, part) => obj.properties[part], schema);
      assert.equal(node.readOnly, true, key);
      assert.equal(node.deprecated, true, key);
      assert.equal(node['x-webvm-scope'], 'legacy', key);
      assert.ok(!Object.hasOwn(node, 'default'));
    }
  }
});

test('unsupported settings are visible in every tool and strict builds leave output unchanged', t => {
  const opts = project(t, { 'index.js': 'function increment(x){return x+1}' }, {
    strength: 'max', vm: { isa: { threadedDispatch: true } },
    overrides: { 'vm.isa.keyedDispatch': true, 'shell.chunkEncryption.enabled': true }
  });
  const plan = planBuild(opts);
  assert.equal(plan.diagnostics.length, 3);
  assert.equal(plan.warnings.length, 3);
  for (const args of [['validate'], ['plan'], ['build', '--dry-run']]) {
    const result = opts.run(...args, '--strict', '--json');
    assert.equal(result.status, 1, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.ok, false);
    assert.deepEqual(report.diagnostics, plan.diagnostics);
    if (report.resolved) {
      assert.equal(report.resolved.vm.isa.threadedDispatch, undefined);
      assert.deepEqual(report.resolved.overrides, {});
    }
  }
  assert.throws(() => pack({ ...opts, strict: true }), /threadedDispatch/);
  assert.equal(fs.existsSync(opts.output), false);
  assert.deepEqual(pack(opts).diagnostics, plan.diagnostics);
});

test('legacy aliases report their actual encodings and normalized overrides are idempotent', () => {
  const { resolved, diagnostics } = resolveProjectConfig({
    detectors: { mode: 'block' }, overrides: { 'ast.stringArray.encoding': 'rc4' }
  });
  assert.equal(resolved.ast.stringArray.encoding, 'xor-base64');
  assert.equal(resolved.detectors.mode, 'score');
  assert.equal(diagnostics.length, 2);
  assert.equal(resolved.overrides['ast.stringArray.encoding'], 'xor-base64');
  assert.deepEqual(resolveProjectConfig(resolved), { resolved, diagnostics: [] });
});

test('build secrets are rejected before publication and never returned in diagnostics', t => {
  const secret = 'fixture-should-not-be-bundled';
  for (const config of [
    { defense: { virtualDebug: { antiLLM: { buildSecret: secret } } } },
    { overrides: { 'defense.virtualDebug.antiLLM.buildSecret': secret } }
  ]) {
    const opts = project(t, { 'app.js': 'let count = 0;' }, config);
    assert.throws(() => pack(opts), /buildSecret/);
    const result = opts.run('plan', '--json');
    assert.equal(result.status, 1);
    assert.ok(!result.stdout.includes(secret) && !result.stderr.includes(secret));
    assert.equal(fs.existsSync(opts.output), false);
  }
});

test('max reports actual nested, single and native functions with source positions across files', t => {
  const opts = project(t, {
    'one.js': 'function add(x){return x+1}\nfunction field(x){return x.id}',
    'two.js': 'function largest(a){return Math.max(...a)}',
    'three.js': 'function* entries(){yield 1}\nfunction copy(o){return {...o}}',
    'vendor.js': 'function ignored(){return 2}'
  }, { strength: 'max', target: { excludeScripts: ['vendor.js'] } });
  const summary = pack(opts);
  const c = summary.coverage;
  assert.deepEqual([c.total, c.nested, c.single, c.fallback, c.skipped], [5, 3, 1, 1, 0]);
  assert.equal(summary.virtualized, 4);
  assert.deepEqual(summary.preservedScripts, ['vendor.js']);
  assert.deepEqual(c.functions.map(fn => [fn.file, fn.line, fn.column, fn.status]), [
    ['one.js', 1, 1, 'nested'], ['one.js', 2, 1, 'nested'],
    ['three.js', 1, 1, 'single'], ['three.js', 2, 1, 'fallback'], ['two.js', 1, 1, 'nested']
  ]);
  assert.equal(c.functions[3].reason, 'spread');
  assert.ok(verifyManifest(opts.output).ok);
});

test('dynamic scope preserves exact source and observable JavaScript results in VM and AST-only builds', t => {
  const code = 'function value(n){ const amount=n+3; return eval /* note */ ("amount") }\r\nglobalThis.out=value(9)';
  const withCode = 'with ({price: 3}) { globalThis.out = price; }';
  for (const enabled of [true, false]) {
    const opts = project(t, { 'eval.js': code, 'with.js': withCode }, {
      strength: 'max', vm: { enabled }
    });
    const summary = pack(opts);
    assert.deepEqual(summary.coverage.dynamicScopeFiles, ['eval.js', 'with.js']);
    assert.equal(summary.virtualized, 0);
    for (const [file, source, expected] of [['eval.js', code, 12], ['with.js', withCode, 3]]) {
      const output = fs.readFileSync(path.join(opts.output, file), 'utf8');
      assert.equal(output, source);
      assert.equal(vm.runInNewContext(output), expected);
    }
  }
});

test('CLI and plugin reject native fallback before replacing existing files, selector skips are distinct', t => {
  const opts = project(t, { 'app.js': 'function invoke(f,x){return [...x]}' });
  fs.mkdirSync(opts.output);
  const target = path.join(opts.output, 'app.js');
  fs.writeFileSync(target, 'previous');
  const result = opts.run('build', '--json', '--fail-on-fallback');
  assert.equal(result.status, 1);
  const failure = JSON.parse(result.stdout);
  assert.equal(failure.coverage.functions[0].reason, 'spread');
  assert.match(failure.errors.join(' '), /app\.js:1:1/);
  assert.throws(() => runBuild(opts.root, [opts.input], {
    failOnFallback: true, publishDir: 'dist-protected', logger: false
  }), /Native fallback/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'previous');
  assert.equal(opts.run('build', '--dry-run', '--fail-on-fallback').status, 1);
  const selected = pack({ ...opts, failOnFallback: true, config: { vm: { exclude: ['invoke'] } } });
  assert.equal(selected.coverage.skipped, 1);
  assert.equal(selected.coverage.fallback, 0);
});

test('disabled fingerprint header is also absent in the delivered client signal', t => {
  const opts = project(t, { 'index.html': '<html></html>' }, { protocol: { fingerprintHeader: { enabled: false } } });
  pack(opts);
  const context = { navigator: {}, addEventListener() {}, fetch: (url, init) => init.headers };
  context.window = context;
  vm.createContext(context);
  for (const file of ['sah-runtime.js', 'sah-guard.js']) {
    vm.runInContext(fs.readFileSync(path.join(opts.output, file), 'utf8'), context);
  }
  const headers = context.fetch('/test');
  assert.equal(headers['X-SA-Fp'], undefined);
  assert.equal(JSON.parse(Buffer.from(headers['X-SA-Attest'], 'base64url')).fph, undefined);
});

test('a normalized non-default still overrides a preset unless a dotted override wins', () => {
  const cfg = { strength: 'off', detectors: { mode: 'block' } };
  const { resolved } = resolveProjectConfig(cfg);
  assert.equal(resolved.detectors.mode, 'score');
  assert.deepEqual(resolveProjectConfig(resolved).resolved, resolved);
  cfg.overrides = { 'detectors.mode': 'off' };
  assert.equal(resolveProjectConfig(cfg).resolved.detectors.mode, 'off');
});

test('plan separates conditional options from effective values and file-based results', t => {
  const { run } = project(t, {}, { strength: 'max', vm: { include: ['named'] } });
  const plan = JSON.parse(run('plan', '--json').stdout);
  assert.equal(plan.inactive['vm.coverage'], 'vm.include');
  assert.equal(plan.inactive['protocol.pow.baseDifficulty'], 'defense.virtualDebug.antiLLM.requireRuntimeProof');
  assert.equal(plan.coverage, undefined);
  const off = JSON.parse(run('plan', '--strength', 'off', '--json').stdout);
  assert.equal(off.inactive['vm.nested.enabled'], 'vm.enabled');
  assert.equal(off.inactive['vm.isa.enginePoolSize'], 'vm.enabled');
  assert.equal(off.inactive['vm.isa.handlerVariants'], 'vm.enabled');
  assert.equal(off.inactive['vm.isa.superOps'], 'vm.enabled');
  assert.equal(off.inactive['ast.stringArray.encoding'], 'ast.stringArray.enabled');
  assert.equal(off.inactive['shell.integrity.enabled'], 'shell.enabled');
  for (const path of Object.keys(off.inactive)) assert.ok(!off.scopes.legacy.includes(path));
});

test('nested argument spread retains receiver, iterable order and argument count', t => {
  const source = [
    'function invoke(object, values) { return object.accept(1, ...values, 4); }',
    'globalThis.result = invoke(globalThis.host, globalThis.values);'
  ].join('\n');
  const opts = project(t, { 'call.js': source });
  const summary = pack(opts);
  assert.equal(summary.coverage.functions[0].status, 'nested');
  assert.notEqual(fs.readFileSync(path.join(opts.output, 'call.js'), 'utf8'), source);
  assert.deepEqual(summary.coverage.dynamicScopeFiles, []);
  const host = { name: 'receiver', accept(...values) { return [this.name, ...values]; } };
  const context = vm.createContext({ host, values: new Set([2, 3]), TextEncoder, TextDecoder, atob, btoa });
  vm.runInContext(fs.readFileSync(path.join(opts.output, 'sah-runtime.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(opts.output, 'call.js'), 'utf8'), context);
  assert.deepEqual(context.result, ['receiver', 1, 2, 3, 4]);
});

test('published field inventory stays in sync with schema, labels and defaults', () => {
  const { reference } = require('../scripts/option-reference');
  const page = fs.readFileSync(path.resolve(__dirname, '../docs/options.md'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(reference(), page);
  for (const key of options.keys()) assert.equal(page.split('| `' + key + '` |').length, 2, key);
});

test('strict fallback gate reports native scope operations even after entering the inner VM', t => {
  const opts = project(t, { 'calc.js': 'function calc(n) { const fee = 3; return eval("n + fee"); }' });
  const summary = pack(opts);
  assert.equal(summary.coverage.nested, 1);
  assert.equal(summary.coverage.functions[0].nativeScope, 'direct_eval');
  const previous = fs.readFileSync(path.join(opts.output, 'sah-runtime.js'));
  assert.throws(() => pack({ ...opts, failOnFallback: true }), e =>
    e.coverage.nested === 1 && e.errors.includes('calc.js: dynamic scope'));
  assert.deepEqual(fs.readFileSync(path.join(opts.output, 'sah-runtime.js')), previous);
});
