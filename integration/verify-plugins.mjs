import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build, version as viteVersion } from 'vite';
import webpack from 'webpack';
import { verifyManifest } from '../src/packer/index.js';
import { webvm } from '../src/plugins/vite.js';
import { WebvmPlugin } from '../src/plugins/webpack.js';

const base = fileURLToPath(new URL('./dist/', import.meta.url));
const outDir = '输出 目录/site';
const binaryName = 'content/样本.bin';
const binary = Buffer.from([0, 1, 13, 10, 255, 0, 128]);
const html = '<!doctype html><html><head><meta charset="utf-8"><title>计数器</title></head>' +
  '<body><main id="app"></main><script type="module" src="./main.js"></script></body></html>';

const apps = {
  React: `
    import { createElement, useState } from 'react';
    import { createRoot } from 'react-dom/client';
    function Counter() {
      const [count, setCount] = useState(0);
      const onClick = async () => setCount((await import('./increment.js')).increment);
      return createElement('button', { onClick }, '点击次数 ' + count);
    }
    createRoot(document.querySelector('#app')).render(createElement(Counter));
  `,
  Vue: `
    import { createApp, h, ref } from 'vue';
    createApp({
      setup() {
        const count = ref(0);
        async function onClick() {
          const { increment } = await import('./increment.js');
          count.value = increment(count.value);
        }
        return () => h('button', { onClick }, '点击次数 ' + count.value);
      }
    }).mount('#app');
  `
};

function fixture(t, app) {
  // Keep the project below this package so both bundlers find the pinned frameworks.
  fs.mkdirSync(base, { recursive: true });
  const root = fs.mkdtempSync(path.join(base, 'WebVM 示例 '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function write(file, data) {
    const dest = path.join(root, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
  }
  write('index.html', html);
  write('main.js', "import './style.css';\n" + app);
  write('style.css', 'button { color: #3054ca; padding: .5rem 1rem; }');
  write('increment.js', 'export const increment = value => value + 1;');
  write('public/' + binaryName, binary);
  write('sah.config.json', '{"strength":"off"}');
  write('config/manifest.json', '\uFEFF{"strength":"off","overrides":{"shell.enabled":true}}');
  write('config/invalid.json', '{');
  return { root, write };
}

async function viaVite(root, options) {
  await build({
    root, configFile: false, base: './', logLevel: 'silent',
    plugins: options ? [webvm(options)] : [],
    build: { outDir, emptyOutDir: true, minify: false, sourcemap: true }
  });
}

// Webpack does not produce a page or copy public/ by default. Use its asset API
// for those two files, leaving JS, CSS, lazy chunks and source maps to Webpack.
const staticAssets = {
  apply(compiler) {
    compiler.hooks.thisCompilation.tap('FixturePage', compilation => {
      compilation.hooks.processAssets.tap({
        name: 'FixturePage', stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL
      }, () => {
        const page = html.replace('</head>', '<link rel="stylesheet" href="style.css"></head>');
        compilation.emitAsset('index.html', new webpack.sources.RawSource(page));
        compilation.emitAsset(binaryName, new webpack.sources.RawSource(binary));
      });
    });
  }
};

async function viaWebpack(root, options) {
  const compiler = webpack({
    mode: 'production', context: root, entry: './main.js', devtool: 'source-map',
    experiments: { css: true },
    optimization: { minimize: false },
    output: {
      path: path.join(root, outDir), clean: true, filename: 'main.js',
      cssFilename: 'style.css', chunkFilename: 'assets/[contenthash].js'
    },
    plugins: [staticAssets, ...(options ? [new WebvmPlugin(options)] : [])]
  });
  await new Promise((resolve, reject) => {
    compiler.run((error, stats) => {
      compiler.close(closeError => {
        if (error || closeError) return reject(error || closeError);
        if (stats.hasErrors()) return reject(new Error(stats.toString({ all: false, errors: true })));
        resolve();
      });
    });
  });
}

function snapshot(root) {
  const dir = path.join(root, outDir);
  const files = new Map();
  for (const name of fs.readdirSync(dir, { recursive: true }).sort()) {
    const file = path.join(dir, name);
    if (fs.statSync(file).isFile()) files.set(name.split(path.sep).join('/'), fs.readFileSync(file));
  }
  return files;
}

function assertUnchanged(actual, baseline) {
  assert.deepEqual([...actual.keys()], [...baseline.keys()]);
  for (const [name, bytes] of baseline) {
    assert.ok(actual.get(name).equals(bytes), 'Output bytes changed: ' + name);
  }
}

const manifestOptions = {
  logger: false,
  configPath: 'config/manifest.json',
  fullOverride: { overrides: { 'shell.integrity.enabled': true } }
};

for (const [label, compile] of [['Vite ' + viteVersion, viaVite], ['Webpack ' + webpack.version, viaWebpack]]) {
  for (const [framework, app] of Object.entries(apps)) {
    test(label + ' / ' + framework + ' preserves builds and produces exact file hashes', async t => {
      const { root } = fixture(t, app);
      await compile(root);
      const baseline = snapshot(root);
      const files = [...baseline.keys()];
      assert.match(baseline.get('index.html').toString(), /计数器/);
      assert.deepEqual(baseline.get(binaryName), binary);
      assert.ok(files.some(file => file.endsWith('.css')));
      assert.ok(files.some(file => file.endsWith('.js.map')));
      assert.ok(files.filter(file => file.endsWith('.js')).length >= 2, 'missing lazy chunk');
      assert.ok(!baseline.has('sah-manifest.json'));

      await compile(root, { logger: false });
      assertUnchanged(snapshot(root), baseline);

      await compile(root, manifestOptions);
      const verified = verifyManifest(path.join(root, outDir), { strict: true });
      assert.ok(verified.ok);
      assert.equal(verified.checked, baseline.size);
      const result = snapshot(root);
      const manifest = JSON.parse(result.get('sah-manifest.json').toString());
      result.delete('sah-manifest.json');
      assertUnchanged(result, baseline);
      const expected = Object.fromEntries([...baseline].map(([file, bytes]) =>
        [file, createHash('sha256').update(bytes).digest('hex')]));
      assert.deepEqual(manifest, expected);
      t.diagnostic('Verified ' + files.length + ' files per build');
    });
  }

  test(label + ' rejects oversized plugin output before installing a manifest', async t => {
    const { root } = fixture(t, 'document.title = "构建体积";');
    await assert.rejects(compile(root, { ...manifestOptions, maxBytes: 1 }), /maxBytes/);
    const files = snapshot(root);
    assert.ok(files.has('index.html'));
    assert.deepEqual(files.get(binaryName), binary);
    assert.ok(!files.has('sah-manifest.json'));
  });

  test(label + ' reports bad configuration and preserves source build errors', async t => {
    const { root, write } = fixture(t, 'document.title = "配置测试";');
    const options = { configPath: 'config/invalid.json', logger: false };
    await assert.rejects(compile(root, options), /invalid\.json/);
    write('main.js', "import './missing-module.js';");
    await assert.rejects(compile(root, options), /missing-module\.js/);
  });
}
