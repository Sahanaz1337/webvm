'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { panel } = require('./panel-fixture');
const template = require.resolve('../root/sahanaz1337/sah.config.full.json');

test('panel serves its local assets and all three dictionaries', async t => {
  const { get } = await panel(t);
  for (const [route, type, pattern] of [
    ['/', 'text/html', /src="\/panel.js"/],
    ['/panel.js', 'text/javascript', /\/api\/state/],
    ['/panel.css', 'text/css', /#strength/]
  ]) {
    const response = await get(route);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type').split(';')[0], type);
    assert.match(await response.text(), pattern);
  }
  for (const locale of ['ZH_CN', 'TW_ZH', 'Eng']) {
    const dictionary = await (await get('/api/i18n?locale=' + locale)).json();
    assert.equal(dictionary.locale, locale);
    assert.ok(dictionary.options.input);
    assert.ok(dictionary.enums.strength.standard);
  }
});

test('state and preview resolve partial settings without writing defaults', async t => {
  const { file, state, post } = await panel(t);
  const initial = await state();
  assert.deepEqual(initial.cfg, {});
  assert.equal(initial.path, file);
  assert.equal(initial.strength, 'standard');
  assert.equal(initial.resolved.input, 'dist');
  assert.ok(initial.schema.options.some(option => option.path === 'input'));
  const config = { strength: 'basic', input: '网站', overrides: { 'vm.coverage': 1 } };
  const preview = await post('/api/resolve', JSON.stringify(config));
  assert.equal(preview.status, 200);
  const { resolved } = await preview.json();
  assert.equal(resolved.input, config.input);
  assert.equal(resolved.output, initial.resolved.output);
  assert.equal(resolved.vm.coverage, 1);
  assert.equal(resolved.vm.scoreThreshold, initial.profiles.basic['vm.scoreThreshold']);
  assert.equal(fs.existsSync(file), false);
});

test('save preserves split UTF-8, writes only supplied fields and rejects stale revisions', async t => {
  const { file, state, post } = await panel(t);
  const original = fs.readFileSync(template);
  const initial = await state();
  const config = { input: '前端项目', locale: 'TW_ZH' };
  const bytes = Buffer.from(JSON.stringify(config));
  const split = bytes.indexOf('前') + 1;
  async function* chunks() {
    yield bytes.subarray(0, split);
    await new Promise(resolve => setTimeout(resolve, 10));
    yield bytes.subarray(split);
  }
  const saved = await post('/api/config', chunks(), initial.revision);
  assert.equal(saved.status, 200);
  const { revision, resolved } = await saved.json();
  assert.notEqual(revision, initial.revision);
  assert.equal(resolved.input, config.input);
  const loaded = await state();
  assert.equal(loaded.revision, revision);
  assert.equal(loaded.i18n.locale, config.locale);
  assert.deepEqual(loaded.cfg, config);
  assert.equal((await post('/api/config', '{}', initial.revision)).status, 409);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), config);
  fs.writeFileSync(file, '{"input":"external"}');
  assert.equal((await post('/api/config', '{}', revision)).status, 409);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"input":"external"}');
  assert.deepEqual(fs.readFileSync(template), original);
});

test('invalid, oversized and cross-origin requests leave the project untouched', async t => {
  const { file, post, state } = await panel(t);
  const { revision } = await state();
  for (const [body, status, headers] of [
    ['{', 400],
    ['{"vm":{"include":[1]}}', 400],
    ['{"vm":{"coverage":2}}', 400],
    ['{"strength":"unknown"}', 400],
    ['{}', 415, { 'content-type': 'text/plain' }],
    ['{}', 403, { origin: 'https://example.invalid' }],
    [JSON.stringify({ input: '界'.repeat(350000) }), 413]
  ]) {
    const response = await post('/api/config', body, revision, headers);
    assert.equal(response.status, status);
    assert.equal((await response.json()).ok, false);
    assert.equal(fs.existsSync(file), false);
  }
  assert.deepEqual((await state()).cfg, {});
});

test('saves preserve UTF-8 BOM and CRLF, including the revision for the next edit', async t => {
  const { file, state, post } = await panel(t);
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, '\uFEFF{\r\n  "input": "界面"\r\n}\r\n');
  let current = await state();
  for (const input of ['应用', '站点']) {
    const response = await post('/api/config', JSON.stringify({ input }), current.revision);
    assert.equal(response.status, 200);
    assert.equal(fs.readFileSync(file, 'utf8'), '\uFEFF{\r\n  "input": "' + input + '"\r\n}\r\n');
    current = await state();
    assert.equal((await response.json()).revision, current.revision);
    assert.deepEqual(current.cfg, { input });
  }
});

test('only one simultaneous save succeeds and incomplete or deleted files signal conflicts', async t => {
  const { file, state, post } = await panel(t);
  const { revision } = await state();
  const updates = ['first', 'second'].map(input => JSON.stringify({ input }));
  const results = await Promise.all(updates.map(body => post('/api/config', body, revision)));
  assert.deepEqual(results.map(res => res.status).sort(), [200, 409]);
  const winner = results.findIndex(res => res.ok);
  const saved = await state();
  assert.deepEqual(saved.cfg, JSON.parse(updates[winner]));
  fs.writeFileSync(file, '{"input":');
  assert.equal((await post('/api/config', '{}', saved.revision)).status, 409);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"input":');
  assert.equal((await state()).ok, false);
  fs.unlinkSync(file);
  assert.equal((await post('/api/config', '{}', saved.revision)).status, 409);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), []);
});
