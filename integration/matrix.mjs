import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { apps, fixture, outDir, viaVite, viaWebpack, snapshot } from './fixtures.mjs';
import { pack, verifyManifest } from '../src/packer/index.js';

export const strengths = ['off', 'basic', 'standard', 'strong', 'max'];
export const bundles = { vite: viaVite, webpack: viaWebpack };
export const frameworks = Object.keys(apps);

export async function makeSites(bundler, framework, destination) {
  const cleanup = [];
  const { root } = fixture({ after: callback => cleanup.push(callback) }, apps[framework]);
  try {
    await bundles[bundler](root);
    const original = snapshot(root);
    const scripts = [...original.keys()].filter(file => file.endsWith('.js'));
    const chunks = scripts.filter(file => file.startsWith('lazy/'));
    assert.equal(chunks.length, 1);
    const chunk = chunks[0];
    const entrypoints = scripts.filter(file => file !== chunk);
    assert.ok(entrypoints.length);
    for (const strength of strengths) {
      // Keep vendor and boot code unchanged. Exercise the real split module
      // on every non-off preset, even when its score is below the threshold.
      const config = {
        strength,
        target: { includeScripts: ['lazy/**/*.js'] },
        vm: { include: ['increment'] }
      };
      const output = path.join(destination, strength);
      const result = pack({ input: path.join(root, outDir), output, config, strict: true });
      for (const entry of entrypoints) {
        assert.deepEqual(fs.readFileSync(path.join(output, entry)), original.get(entry));
      }
      const packed = fs.readFileSync(path.join(output, chunk));
      if (strength === 'off') {
        assert.deepEqual(packed, original.get(chunk));
        assert.equal(result.virtualized, 0);
      } else {
        assert.equal(result.virtualized, 1, bundler + '/' + framework + '/' + strength);
        assert.notDeepEqual(packed, original.get(chunk));
        assert.deepEqual(result.preservedScripts.sort(), [...entrypoints].sort());
        assert.equal(verifyManifest(output, { strict: true }).ok, true);
      }
    }
    return chunk;
  } finally {
    for (const callback of cleanup.reverse()) callback();
  }
}
