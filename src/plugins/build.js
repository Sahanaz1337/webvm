'use strict';

const path = require('node:path');
const { pack } = require('../packer');
const { physicalPath, inside } = require('../packer/plan');
const { loadPluginConfig } = require('./config');

// Run before the upstream tool cleans its output, then recheck with the
// resolved destinations on publication. A nested release could be erased.
function checkPublishDir(root, dirs, { publishDir, outDir }) {
  if (publishDir === undefined) return;
  if (typeof publishDir !== 'string' || !publishDir.trim()) throw new TypeError('Expected a non-empty publishDir');
  const targets = new Set(dirs);
  if (targets.size > 1) throw new Error('publishDir requires a single build output');
  if (outDir) targets.add(path.resolve(root, outDir));
  const output = physicalPath(path.resolve(root, publishDir));
  for (const dir of targets) {
    const input = physicalPath(dir);
    if (!path.relative(input, output)) throw new Error('publishDir must be separate from the original build output');
    if (inside(input, output) || inside(output, input)) throw new Error('publishDir and build output must not overlap');
  }
}

function runBuild(root, dirs, options) {
  checkPublishDir(root, dirs, options);
  const inputs = options.outDir ? [path.resolve(root, options.outDir)] : [...dirs];
  if (!inputs.length) return;
  const { publishDir, strict, maxBytes, failOnFallback } = options;
  const config = loadPluginConfig(root, options);
  const results = inputs.map(input => {
    const output = publishDir === undefined ? input : path.resolve(root, publishDir);
    const result = pack({ input, output, config, strict, maxBytes, failOnFallback });
    if (options.logger !== false) {
      console.log('[webvm] ' + result.files + ' files, ' + result.outputBytes + ' bytes -> ' + output);
      const { fallback, dynamicScopeFiles } = result.coverage;
      if (fallback || dynamicScopeFiles.length) {
        console.warn('[webvm] native fallback: ' + fallback + ' functions, ' + dynamicScopeFiles.length + ' dynamic-scope files');
      }
      for (const warning of result.warnings) console.warn('[webvm] ' + warning);
    }
    return result;
  });
  return results.length === 1 ? results[0] : results;
}

module.exports = { runBuild, checkPublishDir };
