'use strict';

const path = require('node:path');
const { pack } = require('../packer');
const { loadPluginConfig } = require('./config');

// Run after Vite writes the build. Rollup may close a bundle after an error.
function webvm(options = {}) {
  let root = process.cwd();
  let build = {};
  let failed = false;
  return {
    name: 'sahanaz-webvm',
    apply: 'build',
    configResolved(viteConfig) {
      root = path.resolve(viteConfig.root || process.cwd());
      build = viteConfig.build || {};
    },
    buildStart() { failed = false; },
    buildEnd(error) { if (error) failed = true; },
    renderError() { failed = true; },
    closeBundle(error) {
      if (failed || error || build.write === false) return;
      const dir = path.resolve(root, options.outDir || build.outDir || 'dist');
      const config = loadPluginConfig(root, options);
      const summary = pack({
        input: dir, output: dir, config, strict: options.strict, maxBytes: options.maxBytes
      });
      if (options.logger !== false) console.log('[webvm] virtualized ' + summary.virtualized + ' functions -> ' + dir);
      return summary;
    }
  };
}

module.exports = { webvm };
