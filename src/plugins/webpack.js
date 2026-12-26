'use strict';

const path = require('node:path');
const { pack } = require('../packer');
const { loadPluginConfig } = require('./config');

class WebvmPlugin {
  constructor(options = {}) {
    this.options = options;
  }

  apply(compiler) {
    compiler.hooks.done.tapAsync('WebvmPlugin', (stats, callback) => {
      let summary;
      try {
        const compilation = stats?.compilation;
        if (!stats?.hasErrors?.() && !compilation?.errors?.length) {
          const root = compiler.context || process.cwd();
          const output = this.options.outDir || compilation?.outputOptions?.path ||
            compiler.outputPath || compiler.options?.output?.path || 'dist';
          const dir = path.resolve(root, output);
          const config = loadPluginConfig(root, this.options);
          summary = pack({
            input: dir, output: dir, config, strict: this.options.strict, maxBytes: this.options.maxBytes
          });
          if (this.options.logger !== false) console.log('[webvm] webpack packed: ' + summary.virtualized + ' functions');
        }
      } catch (error) {
        return callback(error);
      }
      callback(null, summary);
    });
  }
}

module.exports = { WebvmPlugin };
