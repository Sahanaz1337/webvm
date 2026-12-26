'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { createPanel } = require('../src/panel/server');
const template = require.resolve('../root/sahanaz1337/sah.config.full.json');

async function panel(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm panel '));
  const file = path.join(dir, '项目', 'sah.config.json');
  const server = createPanel(file);
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections?.();
    await closed;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const get = route => fetch(origin + route);
  const state = async () => (await get('/api/state')).json();
  const post = (route, body, revision, headers) => fetch(origin + route, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json',
      ...(revision && { 'x-config-revision': revision }), ...headers },
    body, duplex: 'half'
  });
  return { file, get, state, post };
}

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
