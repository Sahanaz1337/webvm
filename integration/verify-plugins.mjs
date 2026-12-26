import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { test } from 'node:test';
import { version as viteVersion } from 'vite';
import webpack from 'webpack';
import { verifyManifest } from '../src/packer/index.js';
import { apps, fixture, outDir, binary, binaryName, viaVite, viaWebpack, snapshot, assertUnchanged } from './fixtures.mjs';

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
