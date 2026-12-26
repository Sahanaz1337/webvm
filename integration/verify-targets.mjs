import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'vite';
import webpack from 'webpack';
import { webvm } from '../src/plugins/vite.js';
import { WebvmPlugin } from '../src/plugins/webpack.js';
import { verifyManifest } from '../src/packer/index.js';
import { fixture, viaVite, viaWebpack, outDir, snapshot } from './fixtures.mjs';

const options = {
  config: { strength: 'off', overrides: { 'shell.enabled': true, 'shell.integrity.enabled': true } },
  logger: false
};
const invalid = { configPath: 'config/invalid.json', logger: false };
const manifest = 'sah-manifest.json';

for (const bundle of [viaVite, viaWebpack]) {
  test(bundle.name + ' publishes twice without touching the upstream build', async t => {
    const { root, write } = fixture(t, 'document.title = "First";');
    const publishDir = '发布 目录';
    const target = path.join(root, publishDir);
    for (const title of ['First', 'Second']) {
      write('main.js', 'document.title = "' + title + '";');
      await bundle(root, { ...options, publishDir });
      const files = snapshot(root);
      assert.ok(!files.has(manifest));
      const report = verifyManifest(target);
      assert.equal(report.ok, true);
      assert.equal(report.checked, files.size);
      for (const [name, bytes] of files) {
        assert.deepEqual(fs.readFileSync(path.join(target, name)), bytes);
      }
    }
  });
}

function vite(root, settings, opts = options, plugins = []) {
  return build({
    root, configFile: false, logLevel: 'silent', plugins: [webvm(opts), ...plugins],
    build: { minify: false, outDir, ...settings }
  });
}

test('Vite skips SSR, library mode and write:false without reading the web config', async t => {
  const { root, write } = fixture(t, '');
  write('api.js', 'export const render = () => "hello"');
  await vite(root, { ssr: 'api.js' }, invalid);
  await vite(root, { lib: { entry: path.join(root, 'api.js'), formats: ['es'], fileName: 'api' } }, invalid);
  await vite(root, { write: false }, invalid);
  assert.ok(!snapshot(root).has(manifest));
});

test('Vite uses actual output directories and packs all emitted formats once per directory', async t => {
  const { root } = fixture(t, 'document.title = "multi";');
  const dirs = ['site-a', 'site-b'].map(name => path.join(root, name));
  await vite(root, { rollupOptions: { output: dirs.map(dir => ({ dir, format: 'es' })) } });
  for (const dir of dirs) {
    assert.ok(fs.existsSync(path.join(dir, 'index.html')));
    assert.equal(verifyManifest(dir, { strict: true }).ok, true);
  }
  assert.ok(!fs.existsSync(path.join(root, outDir, manifest)));
});

test('a failed Vite write reports the original error without installing a manifest', async t => {
  const { root } = fixture(t, 'document.title = "failed";');
  const failed = { name: 'failed-write', async writeBundle() { throw new Error('upstream write failed'); } };
  await assert.rejects(vite(root, {}, invalid, [failed]), /upstream write failed/);
  const late = { ...failed, writeBundle: { order: 'post', sequential: true, handler: failed.writeBundle } };
  await assert.rejects(vite(root, {}, invalid, [late]), /upstream write failed/);
  assert.ok(!snapshot(root).has(manifest));
});

async function compile(root, { target = 'web', output = {}, opts = options, prepare } = {}) {
  const compiler = webpack({
    mode: 'production', context: root, entry: './api.js', target, optimization: { minimize: false },
    output: { path: path.join(root, 'site'), filename: 'bundle.js', ...output },
    plugins: [new WebvmPlugin(opts)]
  });
  prepare?.(compiler);
  return new Promise((resolve, reject) => {
    compiler.run((error, stats) => {
      compiler.close(closeError => {
        if (error || closeError) return reject(error || closeError);
        if (stats.hasErrors()) return reject(new Error(stats.toString({ all: false, errors: true })));
        resolve(stats);
      });
    });
  });
}

test('Webpack skips Node, Worker and library results without reading the web config', async t => {
  const { root, write } = fixture(t, '');
  write('api.js', 'export function render() { return "hello" }');
  for (const target of ['node', 'node18', 'webworker', ['node', 'es2020']]) {
    await compile(root, { target, opts: invalid });
  }
  await compile(root, { output: { library: { name: 'Site', type: 'var' } }, opts: invalid });
  assert.ok(!fs.existsSync(path.join(root, 'site', manifest)));
});

test('Webpack resolves hashed output paths at emit time', async t => {
  const { root, write } = fixture(t, '');
  write('api.js', 'document.title = "hashed";');
  const dir = path.join(root, 'site-[fullhash:8]');
  const { compilation } = await compile(root, { output: { path: dir } });
  const result = compilation.getPath(dir);
  assert.notEqual(result, dir);
  assert.equal(verifyManifest(result, { strict: true }).checked, 1);
});

test('Webpack cancelled and in-memory output leave previous disk files alone', async t => {
  const { root, write } = fixture(t, '');
  write('api.js', 'document.title = "memory";');
  write('site/previous.txt', 'keep');
  await compile(root, { prepare(compiler) {
    compiler.hooks.shouldEmit.tap('SkipDisk', () => false);
  } });
  const files = new Map();
  await compile(root, { output: { compareBeforeEmit: false }, prepare(compiler) {
    compiler.intermediateFileSystem = compiler.outputFileSystem = {
      mkdir(_name, callback) { callback(); },
      writeFile(name, data, callback) { files.set(name, data); callback(); },
      stat(_name, callback) { callback(Object.assign(new Error('Missing'), { code: 'ENOENT' })); }
    };
  } });
  assert.ok(files.has(path.join(root, 'site/bundle.js')));
  assert.deepEqual(fs.readdirSync(path.join(root, 'site')), ['previous.txt']);
  assert.equal(fs.readFileSync(path.join(root, 'site/previous.txt'), 'utf8'), 'keep');
});

test('Vite rejects a nested publication before clearing the previous site', async t => {
  const { root, write } = fixture(t, 'document.title = "nested";');
  const publishDir = outDir + '/live';
  write(publishDir + '/previous', 'keep');
  await assert.rejects(vite(root, { emptyOutDir: true }, { ...options, publishDir }), /overlap/);
  assert.equal(fs.readFileSync(path.join(root, publishDir, 'previous'), 'utf8'), 'keep');
});

test('Webpack rejects a nested publication before cleaning its output', async t => {
  const { root, write } = fixture(t, '');
  write('api.js', 'document.title = "nested";');
  write('site/live/previous', 'keep');
  await assert.rejects(compile(root, { output: { clean: true }, opts: { ...options, publishDir: 'site/live' } }), /overlap/);
  assert.equal(fs.readFileSync(path.join(root, 'site/live/previous'), 'utf8'), 'keep');
});
