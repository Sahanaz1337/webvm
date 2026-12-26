'use strict';

const path = require('node:path');
const { runBuild, checkPublishDir } = require('./build');

function webvm(options = {}) {
  let root = process.cwd();
  let build = {};
  let failed = false;
  let ready = false;
  const dirs = new Set();
  return {
    name: 'sahanaz-webvm',
    apply: 'build',
    enforce: 'post',
    configResolved(viteConfig) {
      root = path.resolve(viteConfig.root || process.cwd());
      build = viteConfig.build || {};
    },
    buildStart() {
      failed = ready = false;
      dirs.clear();
      if (options.publishDir === undefined || build.ssr || build.lib || build.write === false ||
          this.environment?.config?.consumer === 'server') return;
      const outputs = [build.rollupOptions?.output ?? {}].flat();
      const paths = outputs.map(o => o.dir ? path.resolve(o.dir) : path.resolve(root, build.outDir || 'dist'));
      checkPublishDir(root, paths, options);
    },
    buildEnd(error) { if (error) failed = true; },
    renderStart() { ready = false; },
    renderError() { failed = true; },
    // closeBundle also runs after failed writes. Count only completed disk
    // outputs. Rollup resolves an explicit relative output.dir from cwd.
    writeBundle: {
      order: 'post',
      sequential: true,
      handler(output) {
        if (failed || build.ssr || build.lib || build.write === false ||
            this.environment?.config?.consumer === 'server') return;
        if (output.file && !output.dir && !options.outDir) return;
        const dir = output.dir ? path.resolve(output.dir) : path.resolve(root, build.outDir || 'dist');
        dirs.add(dir);
        ready = true;
      }
    },
    closeBundle(error) {
      if (failed || error || !ready) return;
      ready = false;
      return runBuild(root, dirs, options);
    }
  };
}

module.exports = { webvm };
