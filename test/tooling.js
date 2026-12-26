'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pack, injectTags } = require('../src/packer');
const { resolveConfigObject } = require('../src/config/resolve');
const { validateConfig, schema } = require('../src/config/validate');
const cli = require.resolve('../bin/sah-pack');

function project(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm test '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' });
  const input = path.join(root, 'dist');
  const output = path.join(root, 'dist-protected');
  const file = path.join(root, 'sah.config.json');
  fs.mkdirSync(input);
  return { root, run, file, input, output };
}

test('init creates a local project without changing existing settings', t => {
  const { run, file } = project(t);
  assert.match(run('init').stdout, /created/);
  const cfg = JSON.parse(fs.readFileSync(file));
  assert.equal(cfg.strength, 'standard');
  assert.equal(run('validate').status, 0);
  fs.writeFileSync(file, '{}');
  assert.match(run('init').stdout, /exists/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{}');
  assert.equal(run('init', '-c', 'other/config.json').status, 0);
});

test('no project defaults to cwd, explicit paths resolve from the config directory', t => {
  const { run, input, root } = project(t);
  assert.equal(JSON.parse(run('plan', '--json').stdout).input, input);
  const settings = path.join(root, 'web', 'settings.json');
  fs.mkdirSync(path.dirname(settings));
  fs.writeFileSync(settings, '\uFEFF{"strength":"basic","input":"assets"}');
  const r = run('plan', '--config', settings, '--strength', 'off', '--json');
  assert.equal(r.status, 0, r.stderr);
  const plan = JSON.parse(r.stdout);
  assert.equal(plan.input, path.join(root, 'web', 'assets'));
  assert.equal(plan.strength, 'off');
  assert.equal(plan.resolved.vm.enabled, false);
  assert.match(fs.readFileSync(settings, 'utf8'), /basic/);
});

test('CLI rejects typos, missing files, invalid arguments and broken JSON', t => {
  const { run, file } = project(t);
  for (const args of [['unknown'], ['validate', '--config'], ['validate', '-c', 'missing'],
    ['plan', '--strength', 'other'], ['ui', '--port', '65536'], ['build', '--confg', 'myfile']]) {
    const r = run(...args);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /sah-pack/);
  }
  fs.writeFileSync(file, '{');
  const r = run('validate', '--json');
  assert.equal(r.status, 1);
  assert.match(JSON.parse(r.stdout).errors[0], /Invalid JSON/);
});

test('all presets resolve to valid options with labels for every language', () => {
  const defaults = require('../root/sahanaz1337/sah.config.full.json');
  for (const option of schema.options) {
    assert.deepEqual(option.path.split('.').reduce((value, k) => value?.[k], defaults), option.default, option.path);
  }
  for (const strength of ['off', 'basic', 'standard', 'strong', 'max']) {
    const result = resolveConfigObject({ strength });
    assert.deepEqual(validateConfig(result), []);
    for (const option of schema.options) {
      const actual = option.path.split('.').reduce((value, k) => value?.[k], result);
      if (option.scope === 'legacy') assert.equal(actual, undefined, option.path);
      else assert.notEqual(actual, undefined, option.path);
    }
  }
  for (const locale of ['Eng', 'TW_ZH', 'ZH_CN']) {
    const { options } = require('../root/sahanaz1337/i18n/' + locale + '.json');
    for (const { path } of schema.options) assert.ok(options[path], locale + ' ' + path);
  }
});

test('partial groups and explicit default overrides survive repeated resolution', () => {
  const config = { strength: 'basic', vm: {}, overrides: { 'vm.coverage': 1 } };
  const resolved = resolveConfigObject(config);
  assert.equal(resolved.vm.coverage, 1);
  assert.equal(resolveConfigObject(resolved).vm.coverage, 1);
  assert.equal(resolved.vm.scoreThreshold, 30);
  assert.deepEqual(config.vm, {});
});

test('validation catches unknown fields, wrong shapes, bounds and incompatible values', () => {
  for (const cfg of [null, [], { strength: '' }, { locale: 42 }, { input: ' ' }, { vm: null },
    { vm: { coverage: Infinity } }, { vm: { include: [1] } }, { vm: { typo: true } },
    { overrides: [] }, { overrides: { 'vm.coverage': 2 } }, { overrides: { 'vm.invalid': true } },
    { detectors: { items: { webdriver: { weight: -1 } } } }]) {
    assert.throws(() => resolveConfigObject(cfg), TypeError);
  }
});

test('off keeps JS and HTML byte identical and reports no generated assets', t => {
  const { run, input, output } = project(t);
  const files = { 'app.js': 'const x = 1;\r\n// end', 'index.html': '\uFEFF<header>Test</header>', 'x.bin': Buffer.from([0, 255]) };
  for (const [name, bytes] of Object.entries(files)) fs.writeFileSync(path.join(input, name), bytes);
  const r = run('build', '--strength', 'off', '--json');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).generated, []);
  for (const [name, bytes] of Object.entries(files)) assert.deepEqual(fs.readFileSync(path.join(output, name)), Buffer.from(bytes));
});

test('manifest matches current files, preserves unrelated outputs and includes nested manifests', t => {
  const { input, output } = project(t);
  fs.mkdirSync(path.join(input, 'assets'));
  fs.writeFileSync(path.join(input, 'assets', 'sah-manifest.json'), '{}');
  fs.mkdirSync(output);
  fs.writeFileSync(path.join(output, 'old'), 'keep');
  const config = { strength: 'off', overrides: { 'shell.enabled': true, 'shell.integrity.enabled': true } };
  const summary = pack({ input, output, config });
  const manifest = JSON.parse(fs.readFileSync(path.join(output, 'sah-manifest.json')));
  assert.deepEqual(manifest, { 'assets/sah-manifest.json': createHash('sha256').update('{}').digest('hex') });
  assert.deepEqual({ ...summary.manifest }, manifest);
  assert.match(summary.warnings[0], /old/);
  assert.equal(fs.readFileSync(path.join(output, 'old'), 'utf8'), 'keep');
});

test('overlapping directories and reserved names fail before any output writes', t => {
  const { root, input, output } = project(t);
  for (const out of [root, path.join(input, 'out')]) assert.throws(() => pack({ input, output: out }), /overlap/);
  assert.deepEqual(fs.readdirSync(input), []);
  fs.writeFileSync(path.join(input, 'sah-runtime.js'), 'existing');
  assert.throws(() => pack({ input, output }), /Reserved/);
  assert.equal(fs.existsSync(output), false);
});

test('HTML placement skips header elements and filename mentions', () => {
  const tags = '<script src="sah-runtime.js"></script>';
  const html = '<header>About sah-runtime.js</header><body class="app"></body>';
  const result = injectTags(html, tags);
  assert.match(result, /<body class="app">\s*<script/);
  assert.equal(injectTags(result, tags), result);
});

test('fallback hexadecimal serialization always includes both full 32-bit fields', () => {
  const vm = require('node:vm');
  const sandbox = vm.createContext({});
  vm.runInContext(fs.readFileSync(require.resolve('../src/runtime/sah-defense.js'), 'utf8'), sandbox);
  for (let i = 0; i < 128; i++) {
    assert.match(sandbox.__sahDefense.runtimeProof(), /^[0-9a-f]{16}$/);
  }
});
