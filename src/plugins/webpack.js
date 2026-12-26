'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { runBuild, checkPublishDir } = require('./build');

function isWebBuild(compiler) {
  const output = compiler.options?.output;
  return compiler.platform?.web !== false && output?.environment?.document !== false && !output?.library;
}

// A dev server can write to memory while an older site still exists on disk.
function isDisk(compiler, originalFS) {
  const output = compiler.outputFileSystem;
  return !output || output === fs || output === originalFS;
}

function directory(root, compiler, compilation) {
  const dir = compilation.outputOptions?.path || compiler.outputPath || compiler.options?.output?.path || 'dist';
  return path.resolve(root, compilation.getPath ? compilation.getPath(dir) : dir);
}

class WebvmPlugin {
  constructor(options = {}) {
    this.options = options;
  }

  apply(compiler) {
    const emitted = new WeakSet();
    const originalFS = compiler.intermediateFileSystem;
    const root = compiler.context || process.cwd();
    if (this.options.publishDir !== undefined) {
      compiler.hooks.emit?.tap({ name: 'WebvmPlugin', stage: -10000 }, compilation => {
        if (!isWebBuild(compiler) || !isDisk(compiler, originalFS)) return;
        checkPublishDir(root, [directory(root, compiler, compilation)], this.options);
      });
    }
    compiler.hooks.afterEmit.tap('WebvmPlugin', compilation => { emitted.add(compilation); });
    compiler.hooks.done.tapAsync({ name: 'WebvmPlugin', stage: 10000 }, (stats, callback) => {
      const compilation = stats?.compilation;
      if (!emitted.delete(compilation) || stats.hasErrors?.() || compilation.errors?.length ||
          compilation.needAdditionalPass || !isWebBuild(compiler)) return callback();
      if (!isDisk(compiler, originalFS)) {
        if (this.options.logger !== false) console.warn('[webvm] Skipping custom output filesystem');
        return callback();
      }
      let summary;
      try {
        summary = runBuild(root, [directory(root, compiler, compilation)], this.options);
      } catch (error) {
        return callback(error);
      }
      callback(null, summary);
    });
  }
}

module.exports = { WebvmPlugin };
