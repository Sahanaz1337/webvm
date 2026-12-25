'use strict';

const path = require('path');
const { pack } = require('../packer');

/**
 * Vite plugin: run WebVM packer in place on the final output directory (closeBundle).
 * Usage (vite.config.js):
 *   const { webvm } = require('./src/plugins/vite');
 *   plugins: [webvm({ config: 'sah.config.json' })]
 */
function webvm(options = {}) {
  let resolvedConfig = {};
  return {
    name: 'sahanaz-webvm',
    apply: 'build',
    configResolved(viteConfig) {
      const cfgPath = options.configPath || path.resolve(viteConfig.root || process.cwd(), options.config || 'sah.config.json');
      const fs = require('fs');
      if (fs.existsSync(cfgPath)) {
        try { resolvedConfig = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); } catch (e) { resolvedConfig = {}; }
      }
    },
    closeBundle() {
      // Re-read Vite resolved build dir at closeBundle time via this.environment or fallback options
      const dir = options.outDir || path.resolve(process.cwd(), 'dist');
      const full = options.fullConfig || require(path.resolve(__dirname, '..', '..', 'root', 'sahanaz1337', 'sah.config.full.json'));
      const merged = Object.assign({}, full, resolvedConfig);
      const summary = pack({ input: dir, output: dir, config: merged });
      if (options.logger !== false) console.log('[webvm] virtualized ' + summary.virtualized + ' functions -> ' + dir);
      return summary;
    }
  };
}

module.exports = { webvm };
