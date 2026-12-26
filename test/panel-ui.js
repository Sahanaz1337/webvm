'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { panel } = require('./panel-fixture');

// Run the shipped script against the real HTTP endpoints. Model just the DOM
// operations used by the panel, with a manual clock for debounced previews.
async function open(t, cfg = {}) {
  const { file, origin, get } = await panel(t);
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(cfg));
  const nodes = new Map(), translated = [], tasks = new Set(), controls = new Map();
  const byId = id => nodes.get(id);
  const page = { file, byId, confirm: true };
  class Element {
    constructor(type) {
      this.type = type;
      this.value = '';
      this.children = [];
      this.dataset = {};
      this.attributes = new Map();
      this.classList = { toggle() {} };
    }
    set id(id) { this._id = id; nodes.set(id, this); }
    get id() { return this._id; }
    get valueAsNumber() { return this.value === '' ? NaN : Number(this.value); }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === 'aria-controls') controls.set(v, this);
    }
    getAttribute(k) { return this.attributes.get(k); }
    append(...nodes) {
      for (const child of nodes) child.parentElement = this;
      this.children.push(...nodes);
    }
    replaceChildren(...nodes) { this.children = nodes; }
    scrollIntoView() {}
    remove() {}
    focus() { document.activeElement = this; }
    click() {
      if (this.disabled) return;
      if (this.download) page.filename = this.download;
      else return this.onclick();
    }
  }
  const html = await (await get('/')).text();
  for (const [, tag, attrs] of html.matchAll(/<(\w+)([^>]*)>/g)) {
    const node = new Element(tag);
    node.hidden = /\bhidden\b/.test(attrs);
    node.disabled = /\bdisabled\b/.test(attrs);
    for (const [, name, value] of attrs.matchAll(/\s([\w-]+)="([^"]*)"/g)) {
      node.setAttribute(name, value);
      if (name === 'id') node.id = value;
      if (name === 'data-i') {
        node.dataset.i = value;
        translated.push(node);
      }
    }
  }
  const document = {
    body: new Element('body'), documentElement: {}, createElement: tag => new Element(tag),
    getElementById: byId, querySelectorAll: () => translated
  };
  const script = await (await get('/panel.js')).text();
  await vm.runInNewContext(script, {
    document, Blob,
    URL: {
      createObjectURL(blob) { page.blob = blob; return 'blob:test'; },
      revokeObjectURL() {}
    },
    Option: class { constructor(text, value) { this.text = text; this.value = value; } },
    window: { confirm: () => page.confirm, addEventListener(name, fn) { page[name] = fn; } },
    fetch: (url, options) => fetch(origin + url, options),
    setTimeout(fn) { tasks.add(fn); return fn; },
    clearTimeout(fn) { tasks.delete(fn); }
  }, { filename: 'panel.js' });
  assert.equal(byId('app').hidden, false, byId('notice').textContent);
  page.flush = async () => {
    for (const fn of [...tasks]) {
      tasks.delete(fn);
      await fn();
    }
  };
  page.edit = (key, value) => {
    const field = byId('option-' + key);
    field.focus();
    if (field.type === 'checkbox') field.checked = value;
    else field.value = value;
    field.oninput();
  };
  page.revert = key => controls.get('option-' + key).click();
  page.scope = key => {
    const description = controls.get('option-' + key).parentElement.parentElement;
    return description.children.find(node => node.className === 'scope').textContent;
  };
  return page;
}

test('review and export only the edited project JSON, retaining the last save for comparison', async t => {
  const page = await open(t, { input: '初稿' });
  const { byId: $, edit, flush } = page;
  assert.equal($('save').disabled, true);
  assert.equal($('review').disabled, true);
  edit('input', '新站点');
  assert.equal($('save').disabled, true);
  assert.equal($('export').disabled, true);
  await flush();
  $('review').click();
  assert.equal($('comparison').hidden, false);
  const diff = () => $('changes').children.map(row =>
    row.children.map(cell => cell.children.at(-1).textContent));
  assert.deepEqual(diff(), [['input', '"初稿"', '"新站点"']]);
  $('export').click();
  assert.equal(page.filename, 'sah.config.json');
  assert.equal(page.blob.type, 'application/json');
  assert.deepEqual(JSON.parse(await page.blob.text()), { input: '新站点' });
  assert.equal(JSON.parse(fs.readFileSync(page.file)).input, '初稿');
  await $('save').click();
  assert.equal($('save').disabled, true);
  assert.equal($('undo').disabled, true);
  assert.equal($('after').textContent, '已保存');
  assert.deepEqual(diff(), [['input', '"初稿"', '"新站点"']]);
  assert.deepEqual(JSON.parse(fs.readFileSync(page.file)), { input: '新站点' });
  edit('overrides', '{"target.mode":"vite"}');
  await flush();
  assert.deepEqual(diff(), [['overrides.target.mode', '未设置', '"vite"']]);
  $('undo').click();
  assert.deepEqual(diff(), [['input', '"初稿"', '"新站点"']]);
});

test('invalid drafts remain editable and undo restores the previous language and values', async t => {
  const page = await open(t);
  const { byId: $, edit, flush } = page;
  $('locale').value = 'Eng';
  await $('locale').onchange();
  assert.equal($('export').textContent, 'Export JSON');
  edit('input', '   ');
  edit('overrides', '[');
  assert.equal($('option-input').getAttribute('aria-invalid'), 'true');
  assert.equal($('option-overrides').getAttribute('aria-invalid'), 'true');
  assert.equal($('save').disabled, true);
  assert.equal($('export').disabled, true);
  page.confirm = false;
  $('undo').click();
  assert.equal($('option-input').value, '   ');
  page.confirm = true;
  $('undo').click();
  assert.equal($('locale').value, 'ZH_CN');
  assert.equal($('option-input').value, 'dist');
  assert.equal($('export').disabled, false);
  edit('overrides', '{"unknown":true}');
  await flush();
  assert.match($('notice').textContent, /overrides.unknown/);
  assert.equal($('option-overrides').getAttribute('aria-invalid'), 'true');
  assert.equal($('export').disabled, true);
  assert.equal($('save').disabled, true);
  edit('overrides', '{}');
  edit('input', 'not saved');
  const checking = flush();
  $('undo').click();
  await checking;
  assert.equal($('option-input').value, 'dist');
  assert.equal($('notice').hidden, true);
  assert.equal($('review').disabled, true);
  assert.equal($('option-overrides').getAttribute('aria-invalid'), 'false');
});

test('single-field reset keeps empty groups, baseline overrides and unrelated edits', async t => {
  const original = { target: {}, overrides: { input: 'source', output: 'build' } };
  const page = await open(t, original);
  const { byId: $, edit, flush, revert } = page;
  edit('target.framework', 'vue');
  edit('input', 'new');
  edit('output', 'new output');
  await flush();
  revert('output');
  await flush();
  assert.equal($('option-output').value, 'build');
  revert('target.framework');
  await flush();
  $('export').click();
  assert.deepEqual(JSON.parse(await page.blob.text()), {
    target: {}, overrides: { input: 'new', output: 'build' }
  });
  revert('input');
  await flush();
  assert.equal($('save').disabled, true);
  assert.equal($('review').disabled, true);
  $('export').click();
  assert.deepEqual(JSON.parse(await page.blob.text()), original);
});

test('conflict keeps edits through cancel, another preview and failed reload until confirmed', async t => {
  const page = await open(t);
  const { byId: $, edit, flush, file } = page;
  edit('input', 'draft');
  await flush();
  fs.writeFileSync(file, '{"input":');
  await $('save').click();
  assert.equal($('conflict').hidden, false);
  assert.equal($('save').disabled, true);
  edit('input', 'revised');
  await flush();
  assert.equal($('save').disabled, true);
  $('export').click();
  assert.deepEqual(JSON.parse(await page.blob.text()), { input: 'revised' });
  await $('reload').click();
  assert.match($('notice').textContent, /Invalid JSON/);
  assert.equal($('option-input').value, 'revised');
  assert.equal($('conflict').hidden, false);
  fs.writeFileSync(file, '{"input":"on disk","locale":"TW_ZH"}');
  page.confirm = false;
  await $('reload').click();
  assert.equal($('option-input').value, 'revised');
  page.confirm = true;
  await $('reload').click();
  assert.equal($('conflict').hidden, true);
  assert.equal($('option-input').value, 'on disk');
  assert.equal($('export').textContent, '匯出 JSON');
  assert.equal($('review').disabled, true);
  edit('output', 'build');
  await flush();
  await $('save').click();
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { input: 'on disk', locale: 'TW_ZH', output: 'build' });
});

test('legacy fields never appear as active controls and draft migration can be undone', async t => {
  const original = {
    strength: 'max',
    vm: { isa: { threadedDispatch: true, handlerDecoys: false } },
    detectors: { mode: 'block' },
    overrides: { 'vm.registers.valueXor': true, 'ast.stringArray.encoding': 'rc4', 'vm.coverage': 0.9 }
  };
  const page = await open(t, original);
  const { byId: $, flush } = page;
  assert.equal($('option-vm.isa.threadedDispatch'), undefined);
  assert.equal($('legacy').hidden, false);
  assert.equal($('legacyPaths').children.length, 4);
  $('migrate').click();
  await flush();
  assert.equal($('legacy').hidden, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(page.file)), original);
  $('undo').click();
  assert.equal($('legacy').hidden, false);
  $('migrate').click();
  await flush();
  await $('save').click();
  assert.deepEqual(JSON.parse(fs.readFileSync(page.file)), {
    strength: 'max', vm: { isa: { handlerDecoys: false } }, detectors: {},
    overrides: { 'ast.stringArray.encoding': 'xor-base64', 'vm.coverage': 0.9, 'detectors.mode': 'score' }
  });
});

test('migration keeps a custom execution pool and an explicit instruction fusion opt-out on max', async t => {
  const original = {
    strength: 'max',
    vm: { isa: { enginePoolSize: 5, metamorphic: true } },
    overrides: { 'vm.isa.superOps': false, 'vm.isa.keyedDispatch': true }
  };
  const { byId: $, file, flush, edit, revert } = await open(t, original);
  const pool = $('option-vm.isa.enginePoolSize');
  const fusion = $('option-vm.isa.superOps');
  assert.equal(pool.valueAsNumber, 5);
  assert.equal(fusion.checked, false);
  assert.equal($('legacyPaths').children.length, 2);
  $('migrate').click();
  await flush();
  assert.equal($('legacy').hidden, true);
  edit('vm.isa.enginePoolSize', '1');
  edit('vm.isa.superOps', true);
  await flush();
  assert.equal(pool.valueAsNumber, 1);
  assert.equal(fusion.checked, true);
  revert('vm.isa.enginePoolSize');
  revert('vm.isa.superOps');
  await flush();
  assert.equal(pool.valueAsNumber, 5);
  assert.equal(fusion.checked, false);
  await $('save').click();
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), {
    strength: 'max',
    vm: { isa: { enginePoolSize: 5 } },
    overrides: { 'vm.isa.superOps': false }
  });
});

test('panel exposes all defense response modes and workflow disruption controls in every locale', async t => {
  const original = {
    strength: 'max',
    vm: { isa: { handlerVariants: 3 } },
    defense: { response: 'deny', vmSelfDefense: { workflowDisruption: { mode: 'report' } } },
    overrides: { 'vm.isa.threadedDispatch': true }
  };
  const page = await open(t, original);
  const { byId: $, file, flush, edit } = page;
  const count = $('option-vm.isa.handlerVariants');
  const response = $('option-defense.response');
  const wfEnabled = $('option-defense.vmSelfDefense.workflowDisruption.enabled');
  const wfMode = $('option-defense.vmSelfDefense.workflowDisruption.mode');
  assert.equal(count.valueAsNumber, 3);
  assert.equal(response.value, 'deny');
  assert.equal(wfEnabled.checked, true);
  assert.equal(wfMode.value, 'report');
  assert.equal($('legacyPaths').children.length, 1);
  for (const locale of ['Eng', 'TW_ZH', 'ZH_CN']) {
    $('locale').value = locale;
    await $('locale').onchange();
    const enums = require('../root/sahanaz1337/i18n/' + locale + '.json').enums;
    const labels = enums['defense.response'];
    assert.deepEqual(response.children.map(item => item.value), ['perCheck', 'report', 'warn', 'decoy', 'disrupt', 'deny']);
    for (const item of response.children) assert.equal(item.text, labels[item.value]);
    const wfLabels = enums['defense.vmSelfDefense.workflowDisruption.mode'];
    assert.deepEqual(wfMode.children.map(item => item.value), ['report', 'decoy', 'disrupt', 'deny']);
    for (const item of wfMode.children) assert.equal(item.text, wfLabels[item.value]);
  }
  $('migrate').click();
  await flush();
  assert.equal($('legacy').hidden, true);
  assert.equal(count.valueAsNumber, 3);
  assert.equal(response.value, 'deny');
  assert.equal(wfMode.value, 'report');
  $('export').click();
  assert.deepEqual(JSON.parse(await page.blob.text()), {
    strength: 'max', vm: { isa: { handlerVariants: 3 } },
    defense: { response: 'deny', vmSelfDefense: { workflowDisruption: { mode: 'report' } } },
    overrides: {}
  });
  $('undo').click();
  assert.equal($('legacy').hidden, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), original);
  edit('defense.response', 'warn');
  edit('defense.vmSelfDefense.workflowDisruption.mode', 'disrupt');
  await flush();
  $('migrate').click();
  await flush();
  await $('save').click();
  assert.equal(response.value, 'warn');
  assert.equal(wfMode.value, 'disrupt');
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), {
    strength: 'max', vm: { isa: { handlerVariants: 3 } },
    defense: { response: 'warn', vmSelfDefense: { workflowDisruption: { mode: 'disrupt' } } },
    overrides: {}
  });
});

test('template values chosen on max are saved as explicit handler, response and disruption overrides', async t => {
  const { byId: $, file, edit, flush } = await open(t, { strength: 'max' });
  const count = $('option-vm.isa.handlerVariants');
  const response = $('option-defense.response');
  const wfMode = $('option-defense.vmSelfDefense.workflowDisruption.mode');
  assert.equal(count.valueAsNumber, 8);
  assert.equal(response.value, 'decoy');
  assert.equal(wfMode.value, 'disrupt');
  edit('vm.isa.handlerVariants', '9');
  assert.equal(count.getAttribute('aria-invalid'), 'true');
  assert.equal($('save').disabled, true);
  edit('vm.isa.handlerVariants', '1');
  edit('defense.response', 'perCheck');
  edit('defense.vmSelfDefense.workflowDisruption.mode', 'decoy');
  await flush();
  await $('save').click();
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), {
    strength: 'max',
    overrides: {
      'vm.isa.handlerVariants': 1,
      'defense.response': 'perCheck',
      'defense.vmSelfDefense.workflowDisruption.mode': 'decoy'
    }
  });
  assert.equal(count.valueAsNumber, 1);
  assert.equal(response.value, 'perCheck');
  assert.equal(wfMode.value, 'decoy');
});

test('migration preserves all eight restored server fields, including false and template-valued overrides', async t => {
  const current = {
    strength: 'max',
    protocol: {
      token: { bind: { ua: true } }, attest: { maxBytes: 4096 },
      pow: { enabled: false }, challenge: { status: 429 }
    },
    server: { rateLimit: { enabled: false } },
    overrides: {
      'protocol.token.bind.ipPrefix': false,
      'server.edgeFingerprint.enabled': false,
      'protocol.pow.maxDifficulty': 24
    }
  };
  const original = structuredClone(current);
  original.protocol.pow.adaptive = true;
  original.overrides['vm.isa.keyedDispatch'] = true;
  const page = await open(t, original);
  const { byId: $, flush, file } = page;
  const checkValues = () => {
    assert.equal($('option-protocol.token.bind.ua').checked, true);
    assert.equal($('option-protocol.token.bind.ipPrefix').checked, false);
    assert.equal($('option-server.edgeFingerprint.enabled').checked, false);
    assert.equal($('option-server.rateLimit.enabled').checked, false);
    assert.equal($('option-protocol.pow.enabled').checked, false);
    assert.equal($('option-protocol.pow.maxDifficulty').valueAsNumber, 24);
    assert.equal($('option-protocol.attest.maxBytes').valueAsNumber, 4096);
    assert.equal($('option-protocol.challenge.status').valueAsNumber, 429);
  };
  checkValues();
  assert.equal($('legacyPaths').children.length, 2);
  $('migrate').click();
  await flush();
  checkValues();
  assert.equal($('legacy').hidden, true);
  assert.equal($('undo').disabled, false);
  $('undo').click();
  $('export').click();
  assert.deepEqual(JSON.parse(await page.blob.text()), original);
  assert.equal($('save').disabled, true);
  $('migrate').click();
  await flush();
  await $('save').click();
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), current);
  checkValues();
});

test('server scope labels follow strict mode and parent switches, including revert and undo', async t => {
  const { byId: $, edit, flush, scope, revert } = await open(t, { strength: 'max' });
  const strict = 'defense.virtualDebug.antiLLM.requireRuntimeProof';
  const pow = 'protocol.pow.enabled';
  const challenge = ['protocol.pow.baseDifficulty', 'protocol.pow.maxDifficulty', 'protocol.challenge.status'];
  const inactive = key => '当前未启用，关联设置 · ' + key;
  for (const key of [pow, ...challenge]) assert.equal(scope(key), inactive(strict));
  assert.equal($('option-protocol.pow.maxDifficulty').valueAsNumber, 28);
  edit(strict, false);
  await flush();
  for (const key of [pow, ...challenge]) assert.equal(scope(key), 'Node 服务端');
  edit(pow, false);
  edit('server.rateLimit.enabled', false);
  await flush();
  for (const key of challenge) assert.equal(scope(key), inactive(pow));
  for (const key of ['perTokenPerMinute', 'perIpPerMinute']) {
    assert.equal(scope('server.rateLimit.' + key), inactive('server.rateLimit.enabled'));
  }
  revert(pow);
  await flush();
  assert.equal($('option-protocol.pow.enabled').checked, true);
  for (const key of challenge) assert.equal(scope(key), 'Node 服务端');
  $('undo').click();
  for (const key of [pow, ...challenge]) assert.equal(scope(key), inactive(strict));
  assert.equal(scope('server.rateLimit.perIpPerMinute'), 'Node 服务端');
  assert.equal($('save').disabled, true);
});
