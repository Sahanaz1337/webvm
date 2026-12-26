'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { webvm } = require('../src/plugins/vite');
const { WebvmPlugin } = require('../src/plugins/webpack');
const { loadPluginConfig } = require('../src/plugins/config');

function project(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm plugin '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'public', 'site');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), '<html><head></head><body>Hello</body></html>');
  const write = (value, file = 'sah.config.json') =>
    fs.writeFileSync(path.join(root, file), typeof value === 'string' ? value : JSON.stringify(value));
  return { root, dir, write };
}

function vite(root, options, build = { outDir: 'public/site' }) {
  const plugin = webvm({ logger: false, ...options });
  plugin.configResolved({ root, build });
  return plugin;
}

function webpack(root, options) {
  let done, afterEmit;
  new WebvmPlugin({ logger: false, ...options }).apply({
    context: root,
    hooks: { afterEmit: { tap(name, hook) { afterEmit = hook; } }, done: { tapAsync(name, hook) { done = hook; } } }
  });
  return (stats = { compilation: { outputOptions: { path: 'public/site' } } }) => {
    const calls = [];
    if (stats.compilation) afterEmit(stats.compilation);
    done(stats, (error, summary) => calls.push({ error, summary }));
    assert.equal(calls.length, 1, 'done must complete exactly once');
    if (calls[0].error) throw calls[0].error;
    return calls[0].summary;
  };
}

const hooks = {
  Vite: (root, options) => () => {
    const plugin = vite(root, options);
    plugin.writeBundle.handler({});
    return plugin.closeBundle();
  },
  Webpack: webpack
};

for (const [name, hook] of Object.entries(hooks)) {
  test(`${name} resolves project defaults and relative output paths`, t => {
    const { root, dir, write } = project(t);
    write({ strength: 'off' });
    assert.equal(hook(root)().files, 1);
    assert.deepEqual(fs.readdirSync(dir), ['index.html']);
  });

  test(`${name} accepts a config path or object and applies the final overrides`, t => {
    const { root, dir, write } = project(t);
    write('invalid default config');
    write('\uFEFF{"strength":"off"}', 'custom.json');
    hook(root, { config: 'custom.json' })();
    assert.deepEqual(fs.readdirSync(dir), ['index.html']);
    hook(root, {
      configPath: 'custom.json',
      config: { overrides: { 'shell.enabled': true } },
      fullOverride: { overrides: { 'shell.integrity.enabled': true } }
    })();
    assert.deepEqual(fs.readdirSync(dir).sort(), ['index.html', 'sah-manifest.json']);
  });

  test(`${name} honors fullConfig and project-relative outDir without a default file`, t => {
    const { root, dir } = project(t);
    const output = path.join(root, 'other');
    fs.renameSync(dir, output);
    hook(root, { outDir: 'other', fullConfig: { strength: 'off' } })();
    assert.deepEqual(fs.readdirSync(output), ['index.html']);
  });

  test(name + ' forwards size limits and strict validation without replacing source files', t => {
    const { root, dir, write } = project(t);
    write({ strength: 'off', overrides: { 'shell.enabled': true, 'shell.integrity.enabled': true } });
    const original = fs.readFileSync(path.join(dir, 'index.html'));
    assert.throws(hook(root, { maxBytes: original.length }), /maxBytes/);
    assert.throws(hook(root, { strict: 'true' }), /strict/);
    assert.deepEqual(fs.readdirSync(dir), ['index.html']);
    assert.deepEqual(fs.readFileSync(path.join(dir, 'index.html')), original);
    const result = hook(root, { maxBytes: 2048, strict: true })();
    assert.equal(result.inPlace, true);
    assert.ok(result.outputBytes > original.length);
  });

  test(`${name} reports malformed, missing and invalid configuration before packing`, t => {
    const { root, dir, write } = project(t);
    write('{');
    assert.throws(hook(root), /sah\.config\.json/);
    assert.throws(hook(root, { configPath: 'missing.json' }), { code: 'ENOENT' });
    assert.throws(hook(root, { config: 'missing.json' }), { code: 'ENOENT' });
    assert.throws(hook(root, { config: { strength: 'unknown' } }), /strength/);
    write('[]');
    assert.throws(hook(root), /configuration object/);
    assert.deepEqual(fs.readdirSync(dir), ['index.html']);
  });
}

test('plugin layers preserve sibling keys, replace arrays and leave the caller unchanged', t => {
  const { root, write } = project(t);
  write({ shell: { integrity: { enabled: false } }, vm: { include: ['b'] } }, 'site.json');
  const fullConfig = { shell: { enabled: false }, vm: { include: ['a'] } };
  const config = loadPluginConfig(root, {
    fullConfig,
    configPath: 'site.json',
    config: { shell: { integrity: { blockSize: 2048 } } },
    fullOverride: { shell: { enabled: true } }
  });
  assert.deepEqual(config, {
    shell: { enabled: true, integrity: { enabled: false, blockSize: 2048 } },
    vm: { include: ['b'] }
  });
  assert.deepEqual(fullConfig, { shell: { enabled: false }, vm: { include: ['a'] } });
  assert.deepEqual(loadPluginConfig(root, { configPath: 'site.json', config: 'missing.json' }).vm.include, ['b']);
});

test('Vite skips failed and unwritten builds, then reloads configuration on rebuild', t => {
  const { root, write } = project(t);
  write('{');
  const plugin = vite(root);
  plugin.buildEnd(new Error('build failed'));
  assert.equal(plugin.closeBundle(), undefined);
  plugin.buildStart();
  plugin.renderError(new Error('render failed'));
  assert.equal(plugin.closeBundle(), undefined);
  plugin.buildStart();
  assert.equal(plugin.closeBundle(new Error('close after failure')), undefined);
  assert.equal(vite(root, {}, { write: false }).closeBundle(), undefined);
  write({ strength: 'off' });
  plugin.buildStart();
  plugin.writeBundle.handler({});
  assert.equal(plugin.closeBundle().files, 1);
  write('invalid');
  plugin.buildStart();
  plugin.writeBundle.handler({});
  assert.throws(() => plugin.closeBundle(), /sah\.config\.json/);
});

test('Webpack skips failed compilations without touching existing files or reading config', t => {
  const { root, write } = project(t);
  write('{');
  const run = webpack(root);
  assert.equal(run({ hasErrors: () => true }), undefined);
  assert.equal(run({ compilation: { errors: [new Error('failed')] } }), undefined);
  write({ strength: 'off' });
  assert.equal(run().files, 1);
});

test('Vite consumes successful writes only once and ignores partially emitted multi-output builds', t => {
  const { root, dir, write } = project(t);
  write({ strength: 'off', overrides: { 'shell.enabled': true, 'shell.integrity.enabled': true } });
  const plugin = vite(root);
  plugin.buildStart();
  assert.equal(plugin.closeBundle(), undefined);
  plugin.writeBundle.handler({ dir });
  plugin.renderStart();
  assert.equal(plugin.closeBundle(), undefined);
  assert.deepEqual(fs.readdirSync(dir), ['index.html']);
  plugin.buildStart();
  plugin.writeBundle.handler({ dir });
  plugin.writeBundle.handler({ dir });
  assert.equal(plugin.closeBundle().files, 1);
  assert.equal(plugin.closeBundle(), undefined);
});

test('Vite skips server environments, unwritten builds and ambiguous single-file destinations', t => {
  const { root, dir, write } = project(t);
  write('{');
  for (const [build, context, output] of [
    [{}, { environment: { config: { consumer: 'server' } } }, { dir }],
    [{ write: false }, {}, { dir }],
    [{}, {}, { file: path.join(dir, 'single.js') }]
  ]) {
    const plugin = vite(root, {}, build);
    plugin.writeBundle.handler.call(context, output);
    assert.equal(plugin.closeBundle(), undefined);
  }
});

test('publishDir must be independent and unambiguous', t => {
  const { root, dir, write } = project(t);
  write({ strength: 'off' });
  for (const hook of Object.values(hooks)) {
    assert.throws(hook(root, { publishDir: 'public/site' }), /separate/);
    assert.throws(hook(root, { publishDir: 'public/site/sub' }), /overlap/);
    assert.throws(hook(root, { publishDir: ' ' }), /publishDir/);
    assert.throws(hook(root, { publishDir: false }), /publishDir/);
  }
  const plugin = vite(root, { publishDir: 'published' });
  plugin.writeBundle.handler({ dir });
  plugin.writeBundle.handler({ dir: path.join(root, 'other') });
  assert.throws(() => plugin.closeBundle(), /single build output/);
  assert.equal(fs.existsSync(path.join(root, 'published')), false);
});
