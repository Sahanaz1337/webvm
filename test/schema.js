'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { editorSchema } = require('../src/config/editor-schema');
const { reserved, schema, validateConfig } = require('../src/config/validate');
const cli = require.resolve('../bin/sah-pack');
const locales = ['ZH_CN', 'TW_ZH', 'Eng'];

function lookup(root, path) {
  let node = root;
  for (const key of path.split('.')) {
    assert.equal(node.type, 'object', path);
    assert.equal(node.additionalProperties, false, path);
    assert.equal(node.required, undefined, path);
    node = node.properties[key];
    assert.ok(node, path);
  }
  return node;
}

for (const locale of locales) {
  test('draft-07 fields, bounds, translations and override references in ' + locale, () => {
    const dictionary = require('../root/sahanaz1337/i18n/' + locale + '.json');
    const root = editorSchema(locale);
    assert.equal(root.$schema, 'http://json-schema.org/draft-07/schema#');
    assert.equal(root.properties.$schema.type, 'string');
    const overrides = root.properties.overrides;
    assert.equal(overrides.additionalProperties, false);
    assert.deepEqual(Object.keys(overrides.properties).sort(),
      schema.options.map(option => option.path).filter(path => !reserved.has(path)).sort());

    for (const option of schema.options) {
      const { path, type, min, max } = option;
      const node = lookup(root, path);
      assert.equal(node.title, dictionary.options[path], path);
      assert.ok(node.description.includes(dictionary.options[path]), path);
      assert.equal(node.type, type === 'enum' ? 'string' : type, path);
      assert.deepEqual(node.default, option.default, path);
      const aliases = Object.keys(option.aliases || {});
      assert.deepEqual(node.enum, option.enum && [...option.enum, ...aliases], path);
      assert.deepEqual(node['x-webvm-aliases'], option.aliases, path);
      for (const old of aliases) assert.ok(node.description.includes(old + ' → ' + option.aliases[old]));
      assert.equal(node.minimum, min ?? (type === 'integer' ? Number.MIN_SAFE_INTEGER : undefined), path);
      assert.equal(node.maximum, max ?? (type === 'integer' ? Number.MAX_SAFE_INTEGER : undefined), path);
      if (type === 'array') {
        if (path === 'target.includeScripts' || path === 'target.excludeScripts') {
          assert.equal(node.items.type, 'string');
          const pattern = new RegExp(node.items.pattern, 'u');
          assert.ok(pattern.test('assets/**/*.js'));
          assert.ok(!pattern.test('../dist/app.js'));
        } else assert.deepEqual(node.items, { type: 'string' }, path);
      }
      if (type === 'enum' && dictionary.enums[path]) {
        for (const key of option.enum) assert.ok(node.description.includes(dictionary.enums[path][key] ?? key) ||
          dictionary.enums[path][key] === key, path + '.' + key);
      }
      if (!reserved.has(path)) {
        const { $ref } = overrides.properties[path];
        assert.ok($ref.startsWith('#/'));
        assert.equal($ref.slice(2).split('/').reduce((obj, key) => obj[key], root), node, path);
      }
    }
  });
}

test('editor paths and metadata follow the project validator', () => {
  const { properties } = editorSchema();
  assert.deepEqual([...reserved].sort(), ['$schema', 'locale', 'overrides', 'strength', 'version']);
  for (const key of reserved) {
    assert.equal(Object.hasOwn(properties.overrides.properties, key), false);
    assert.ok(validateConfig({ overrides: { [key]: 'x' } }).length);
  }
  for (const key of ['input', 'output']) {
    const rule = properties[key];
    for (const value of ['', '   ', '\t\r\n', '站点', '  build  ']) {
      const accepted = value.length >= rule.minLength && new RegExp(rule.pattern).test(value);
      assert.equal(accepted, validateConfig({ [key]: value }).length === 0);
    }
  }
  assert.equal(Object.hasOwn(properties, 'target.mode'), false);
  assert.equal(Object.hasOwn(properties.overrides.properties, 'target'), false);
  assert.deepEqual(validateConfig({ $schema: './schema.json', overrides: { 'target.mode': 'vite' } }), []);
});

test('generated schemas are independent of previous callers and reject unknown locales', () => {
  const doc = editorSchema();
  doc.properties.locale.enum.push('invalid');
  doc.properties.overrides.default.input = 'modified';
  assert.deepEqual(editorSchema().properties.locale.enum, locales);
  assert.deepEqual(editorSchema().properties.overrides.default, {});
  assert.throws(() => editorSchema('unknown'), /locale/i);
});

test('schema CLI prints JSON directly and checks locale arguments', () => {
  const run = (...args) => spawnSync(process.execPath, [cli, 'schema', ...args], { encoding: 'utf8' });
  for (const locale of [undefined, ...locales]) {
    const result = run(...(locale ? ['--locale', locale] : []));
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), editorSchema(locale ?? 'ZH_CN'));
  }
  for (const args of [['--locale', 'unknown'], ['--locale']]) {
    const result = run(...args);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /locale/i);
  }
});
