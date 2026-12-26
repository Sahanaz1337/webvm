'use strict';

const schema = require('../../root/sahanaz1337/sah.config.schema.json');
const options = new Map(schema.options.map(o => [o.path, o]));
const groups = new Set();
for (const key of options.keys()) {
  const parts = key.split('.');
  while (parts.length > 1) {
    parts.pop();
    groups.add(parts.join('.'));
  }
}

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const types = {
  boolean: v => typeof v === 'boolean',
  string: v => typeof v === 'string',
  number: Number.isFinite,
  integer: Number.isSafeInteger,
  object: isObject,
  array: Array.isArray,
  enum: (v, o) => o.enum.includes(v) || (typeof v === 'string' && Object.hasOwn(o.aliases || {}, v))
};
const validPattern = /^(?![!\/\\]|[a-zA-Z]:)(?!.*(?:^|[\/\\])\.\.(?:[\/\\]|$))(?=.*\S)[^\r\n\x00]+$/;
const reserved = new Set(['version', 'locale', 'strength', 'overrides', '$schema']);

function validateConfig(config) {
  const errors = [];
  function check(key, value, label = key) {
    const option = options.get(key);
    if (!option) return errors.push(label + ': unknown option');
    if (!types[option.type](value, option)) {
      const expected = option.enum ? option.enum.join(' | ') : option.type;
      return errors.push(label + ': expected ' + expected);
    }
    if (key === 'defense.virtualDebug.antiLLM.buildSecret' && value !== '') {
      errors.push(label + ': remove this field. Client configuration cannot store a secret');
    }
    if ((option.min != null && value < option.min) || (option.max != null && value > option.max)) errors.push(label + ': out of range');
    if (option.type === 'array' && value.some(x => typeof x !== 'string')) {
      errors.push(label + ': expected an array of strings');
    }
    if (key === 'target.includeScripts' || key === 'target.excludeScripts') {
      if (value.some(pattern => typeof pattern === 'string' && !validPattern.test(pattern))) {
        errors.push(label + ': expected project-relative patterns, e.g. assets/**/*.js');
      }
    }
    if ((key === 'input' || key === 'output') && !value.trim()) errors.push(label + ': empty path');
  }
  function visit(obj, prefix) {
    for (const [name, value] of Object.entries(obj)) {
      const key = prefix + name;
      if (key === '$schema' && typeof value === 'string') continue;
      if (!name || name.includes('.')) errors.push(key + ': dotted keys belong in overrides');
      else if (groups.has(key)) {
        if (!isObject(value)) errors.push(key + ': expected object');
        else visit(value, key + '.');
      } else check(key, value);
    }
  }
  if (!isObject(config)) return ['config: expected object'];
  visit(config, '');
  if (isObject(config.overrides)) {
    for (const [key, value] of Object.entries(config.overrides)) {
      if (reserved.has(key)) errors.push('overrides.' + key + ': use the top-level field');
      else check(key, value, 'overrides.' + key);
    }
  }
  return errors;
}

function assertConfig(config) {
  const errors = validateConfig(config);
  if (errors.length) {
    const error = new TypeError(errors.join('\n'));
    error.errors = errors;
    throw error;
  }
}

module.exports = { assertConfig, validateConfig, schema, reserved, validPattern, options };
