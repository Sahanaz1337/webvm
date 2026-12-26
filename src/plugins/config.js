'use strict';

const { readProject } = require('../config/project');
const path = require('node:path');

function isRecord(value) {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// Overlay config objects without mutating the plugin options. Arrays replace lists.
function merge(base, patch, source) {
  if (!isRecord(patch)) throw new TypeError(`[webvm] ${source} must be a configuration object`);
  const result = { ...base, ...patch };
  for (const [key, value] of Object.entries(patch)) {
    if (Object.hasOwn(base, key) && isRecord(base[key]) && isRecord(value)) {
      result[key] = merge(base[key], value, source);
    }
  }
  return result;
}

// Pass raw layers to pack(), which applies presets and validates the result once.
function loadPluginConfig(root, options) {
  const { fullConfig = {}, configPath, config, fullOverride = {} } = options;
  let result = merge({}, fullConfig, 'fullConfig');
  const file = configPath === undefined && typeof config === 'string' ? config : configPath;
  if (file !== undefined || config === undefined) {
    if (file !== undefined && (typeof file !== 'string' || !file.trim())) {
      throw new TypeError('[webvm] Expected a non-empty configuration path');
    }
    const resolved = path.resolve(root, file ?? 'sah.config.json');
    result = merge(result, readProject(resolved, file === undefined).cfg, resolved);
  }
  if (config !== undefined && typeof config !== 'string') result = merge(result, config, 'config');
  return merge(result, fullOverride, 'fullOverride');
}

module.exports = { loadPluginConfig };
