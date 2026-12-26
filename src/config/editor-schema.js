'use strict';

const { schema, reserved, validPattern } = require('./validate');

const locales = schema.options.find(option => option.path === 'locale').enum;
const descriptions = {
  ZH_CN: '先应用强度预设，再应用与模板默认值不同的配置，最后应用 overrides 中的点路径设置。',
  TW_ZH: '先套用強度預設，再套用與範本預設值不同的設定，最後套用 overrides 中的點路徑設定。',
  Eng: schema.description
};

function group() {
  return { type: 'object', properties: {}, additionalProperties: false };
}

function field(option, dictionary) {
  const { path, type, min, max } = option;
  const label = dictionary.options[path] || path;
  const result = {
    title: label, description: label,
    type: type === 'enum' ? 'string' : type,
    'x-webvm-scope': option.scope
  };
  if (option.scope === 'legacy') {
    result.deprecated = true;
    result.readOnly = true;
    result.description += '\n' + dictionary.scope.legacy;
    if (path === 'defense.virtualDebug.antiLLM.buildSecret') result.maxLength = 0;
  } else {
    result.default = structuredClone(option.default);
    result.description += '\n' + dictionary.scope[option.scope];
  }
  if (type === 'enum') {
    result.enum = [...option.enum, ...Object.keys(option.aliases || {})];
    if (option.aliases) {
      result['x-webvm-aliases'] = { ...option.aliases };
      for (const [old, current] of Object.entries(option.aliases)) {
        result.description += '\n' + old + ' → ' + current;
      }
    }
    const { enums } = dictionary;
    const names = enums[path] || enums[path.split('.').at(-1)] || enums[path.slice(0, path.lastIndexOf('.'))];
    if (names) {
      for (const key of result.enum) {
        if (names[key] && names[key] !== key) result.description += '\n' + key + ' = ' + names[key];
      }
    }
  }
  if (type === 'array') result.items = { type: 'string' };
  if (path === 'target.includeScripts' || path === 'target.excludeScripts') {
    result.items.pattern = validPattern.source;
  }
  if (type === 'integer') {
    result.minimum = Number.MIN_SAFE_INTEGER;
    result.maximum = Number.MAX_SAFE_INTEGER;
  }
  if (min != null) result.minimum = min;
  if (max != null) result.maximum = max;
  if (path === 'input' || path === 'output') {
    result.minLength = 1;
    result.pattern = '\\S';
  }
  if (path === 'overrides') Object.assign(result, group());
  return result;
}

function editorSchema(locale = 'ZH_CN') {
  if (!locales.includes(locale)) throw new Error('Invalid locale. Expected ' + locales.join(' | '));
  const dictionary = require('../../root/sahanaz1337/i18n/' + locale + '.json');
  const root = {
    $schema: 'http://json-schema.org/draft-07/schema#',
    title: schema.title,
    description: descriptions[locale],
    ...group()
  };
  root.properties.$schema = { type: 'string' };
  for (const option of schema.options) {
    const parts = option.path.split('.');
    const name = parts.pop();
    let current = root;
    for (const part of parts) current = current.properties[part] ??= group();
    current.properties[name] = field(option, dictionary);
  }

  // Reuse the nested fields directly. A dotted key is literal inside overrides.
  const overrides = root.properties.overrides.properties;
  for (const { path } of schema.options) {
    if (reserved.has(path)) continue;
    overrides[path] = { $ref: '#/properties/' + path.split('.').join('/properties/') };
  }
  return root;
}

module.exports = { editorSchema };
