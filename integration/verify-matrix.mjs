import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';
import { bundles, frameworks, strengths, makeSites } from './matrix.mjs';

async function loadChunk(directory, chunk, bundler) {
  const context = vm.createContext({ TextEncoder, TextDecoder, console });
  context.window = context.self = context;
  const run = file => vm.runInContext(fs.readFileSync(path.join(directory, file), 'utf8'),
    context, { filename: file, timeout: 5000 });
  if (fs.existsSync(path.join(directory, 'sah-runtime.js'))) run('sah-runtime.js');
  if (bundler === 'vite') {
    const mod = new vm.SourceTextModule(fs.readFileSync(path.join(directory, chunk), 'utf8'), { context });
    await mod.link(() => assert.fail('Unexpected dependency in the independent counter chunk'));
    await mod.evaluate({ timeout: 5000 });
    return mod.namespace;
  }

  // Webpack registers a module factory with its chunk loader.
  run(chunk);
  const factory = Object.values(context.webpackChunk[0][1])[0];
  const exports = {};
  factory({}, exports, {
    r: obj => Object.defineProperty(obj, '__esModule', { value: true }),
    d: (obj, getters) => {
      for (const [key, get] of Object.entries(getters)) Object.defineProperty(obj, key, { get });
    }
  });
  return exports;
}

for (const bundler of Object.keys(bundles)) {
  for (const framework of frameworks) {
    test(bundler + ' / ' + framework + ' executes split business logic on all five presets', async t => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm-sites-'));
      t.after(() => fs.rmSync(root, { recursive: true, force: true }));
      const chunk = await makeSites(bundler, framework, root);
      for (const strength of strengths) {
        const api = await loadChunk(path.join(root, strength), chunk, bundler);
        for (const value of [0, 1, 43, 98, 99, 100]) {
          assert.equal(api.increment(value), value >= 99 ? 0 : value + 1, strength + ' / ' + value);
        }
      }
    });
  }
}
