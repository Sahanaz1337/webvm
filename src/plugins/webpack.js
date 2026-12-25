'use strict';

const path = require('path');
const fs = require('fs');
const { pack } = require('../packer');
const { resolveConfigObject } = require('../config/resolve');

/**
 * Webpack plugin: pack the final output directory in place on 'done'.
 * Usage: new WebvmPlugin({ config: 'sah.config.json', fullConfig })
 */
class WebvmPlugin {
  constructor(options = {}) {
    this.options = options;
  }
  apply(compiler) {
    compiler.hooks.done.tapAsync('WebvmPlugin', (stats, callback) => {
      const dir = stats && stats.compilation && stats.compilation.outputOptions
        ? stats.compilation.outputOptions.path
        : path.resolve(process.cwd(), 'dist');
      try {
        let user = {};
        if (this.options.config) {
          const p = path.resolve(compiler.context || process.cwd(), this.options.config);
          if (fs.existsSync(p)) user = JSON.parse(fs.readFileSync(p, 'utf8'));
        }
        const full = this.options.fullConfig || require('../../root/sahanaz1337/sah.config.full.json');
        const cfg = resolveConfigObject(Object.assign({}, user)); void full;
        const summary = pack({ input: dir, output: dir, config: cfg });
        if (this.options.logger !== false) console.log('[webvm] webpack packed: ' + summary.virtualized + ' functions');
        callback(null, summary);
      } catch (e) {
        callback(e);
      }
    });
  }
}

module.exports = { WebvmPlugin };
