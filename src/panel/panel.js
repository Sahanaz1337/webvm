'use strict';

const $ = id => document.getElementById(id);
const copy = value => JSON.parse(JSON.stringify(value));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const has = (obj, key) => Object.hasOwn(obj || {}, key);
const get = (obj, path) => path.split('.').reduce((o, k) => o?.[k], obj);
const locales = ['ZH_CN', 'TW_ZH', 'Eng'];
const strings = {
  title: ['构建配置', '建置設定', 'Build settings'],
  hint: ['下方显示配置合并结果。实际函数覆盖见构建报告。', '下方顯示設定合併結果。實際函式涵蓋見建置報告。', 'Merged settings are shown below. See the build report for actual function coverage.'],
  inactive: ['当前未启用，关联设置', '目前未啟用，關聯設定', 'Inactive, controlled by'],
  legacyTitle: ['旧版配置', '舊版設定', 'Legacy settings'],
  legacyHint: ['已停用的字段会被忽略，旧名称按现行名称解析。迁移仅修改草稿，保存前可以撤销。', '已停用的欄位會被忽略，舊名稱按現行名稱解析。遷移只修改草稿，儲存前可復原。', 'Retired fields are ignored. Old names are normalized. Migration edits your draft only and can be undone before saving.'],
  legacyList: ['查看受影响的字段', '檢視受影響的欄位', 'View affected fields'],
  migrate: ['清理旧字段并更新名称', '清理舊欄位並更新名稱', 'Remove retired fields and update names'],
  search: ['搜索名称或配置路径', '搜尋名稱或設定路徑', 'Search by name or path'],
  modified: ['仅看已修改', '只看已修改', 'Changes only'],
  save: ['保存配置', '儲存設定', 'Save settings'],
  saved: ['已保存', '已儲存', 'Saved'],
  saving: ['保存中…', '儲存中…', 'Saving…'],
  pending: ['有未保存的更改', '有尚未儲存的變更', 'Unsaved changes'],
  reset: ['还原', '還原', 'Revert'],
  invalid: ['请修正标记的字段', '請修正標記的欄位', 'Check the highlighted fields'],
  array: ['请输入 JSON 字符串数组', '請輸入 JSON 字串陣列', 'Enter a JSON array of strings'],
  string: ['路径不能为空', '路徑不可留空', 'Enter a path'],
  object: ['请输入有效的 JSON 对象', '請輸入有效的 JSON 物件', 'Enter a valid JSON object'],
  integer: ['请输入整数', '請輸入整數', 'Enter an integer'],
  number: ['请输入数字', '請輸入數字', 'Enter a number'],
  conflict: ['磁盘上的配置已更改。草稿已保留在本页，可先导出 JSON，再载入磁盘版本。', '磁碟上的設定已變更。草稿仍保留在本頁，可先匯出 JSON，再載入磁碟版本。', 'The file changed on disk. Your draft is still here. Export it before reloading to keep a copy.'],
  reload: ['载入磁盘版本', '載入磁碟版本', 'Reload file'],
  reloadConfirm: ['要用磁盘上的配置替换本页草稿吗？', '要用磁碟上的設定取代本頁草稿嗎？', 'Replace the current draft with the file on disk?'],
  reloading: ['正在载入…', '正在載入…', 'Reloading…'],
  undo: ['撤销全部', '還原全部', 'Discard changes'],
  undoConfirm: ['要撤销本页所有未保存的更改吗？', '要還原本頁所有尚未儲存的變更嗎？', 'Discard all unsaved edits on this page?'],
  export: ['导出 JSON', '匯出 JSON', 'Export JSON'],
  field: ['配置字段', '設定欄位', 'Setting'],
  before: ['原始值', '原始值', 'Original'],
  after: ['草稿值', '草稿值', 'Draft'],
  unset: ['未设置', '未設定', 'Not set'],
  review: ['查看更改', '檢視變更', 'Review changes'],
  recent: ['本次已保存', '本次已儲存', 'Last save'],
  unchanged: ['暂无更改', '尚無變更', 'No changes'],
  checking: ['正在校验…', '正在驗證…', 'Checking…'],
  groups: ['配置分组', '設定群組', 'Setting groups'],
  empty: ['没有符合条件的选项', '沒有符合條件的選項', 'No matching settings'],
  all: ['全部选项', '全部選項', 'All settings'],
  project: ['项目与路径', '專案與路徑', 'Project & paths'],
  shell: ['外壳', '外殼', 'Shell'],
  vm: ['虚拟机', '虛擬機', 'Virtual machine'],
  ast: ['代码转换', '程式碼轉換', 'Code transforms'],
  detectors: ['检测器', '偵測器', 'Detectors'],
  protocol: ['协议', '通訊協定', 'Protocol'],
  server: ['服务端', '伺服器', 'Server'],
  runtime: ['运行时', '執行階段', 'Runtime'],
  defense: ['防护', '防護', 'Defense'],
  overrides: ['显式覆盖', '明確覆寫', 'Overrides']
};

let state, draft, resolved, inactive, language, dictionary, active = 'project';
let busy = '', conflict = false, checking = false, previewError = null;
let requestId = 0, localeId = 0, timer, lastSave = [];
const rows = new Map();
const groups = new Map();
const invalid = new Set();
const t = key => strings[key]?.[locales.indexOf(language)] || key;
const label = key => dictionary.options[key] || key;

function element(tag, parent, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  parent.append(node);
  return node;
}

async function request(url, config, headers) {
  const response = await fetch(url, config === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(config)
  });
  if (response.status === 409) throw Object.assign(new Error(t('conflict')), { status: 409 });
  const body = await response.json();
  if (!response.ok || body.ok === false) {
    throw new Error(body.errors?.join('\n') || body.error || response.statusText);
  }
  return body;
}

function notice(error) {
  $('notice').hidden = !error;
  $('notice').textContent = error?.message || '';
}

// Only touch schema paths. Unchanged settings keep their original representation,
// including the distinction between a preset default and an explicit override.
function set(obj, path, value) {
  const keys = path.split('.');
  const key = keys.pop();
  const parents = [];
  let original = state.cfg;
  for (const part of keys) {
    original = original?.[part];
    if (original === undefined) parents.push([obj, part]);
    obj = obj[part] ??= {};
  }
  if (value === undefined) delete obj[key];
  else obj[key] = value;
  for (const [parent, part] of parents.reverse()) {
    if (Object.keys(parent[part]).length === 0) delete parent[part];
  }
}

function override(path, value) {
  draft.overrides ??= {};
  if (value === undefined) delete draft.overrides[path];
  else draft.overrides[path] = value;
  if (!state.cfg.overrides && !Object.keys(draft.overrides).length) delete draft.overrides;
}

function revert(path) {
  invalid.delete(path);
  const value = get(state.cfg, path);
  set(draft, path, value === undefined ? undefined : copy(value));
  if (path !== 'overrides') override(path, state.cfg.overrides?.[path]);
  preview(0, path);
}

function changed(path) {
  if (path === 'overrides' && state.cfg.overrides && draft.overrides) {
    return invalid.has(path) || differences(state.cfg.overrides, draft.overrides).length > 0;
  }
  return invalid.has(path) || !same(get(draft, path), get(state.cfg, path))
    || !same(draft.overrides?.[path], state.cfg.overrides?.[path]);
}

// Compare the project JSON, not the hundreds of derived values that can change
// with a preset. Arrays are one setting. Dotted overrides get their own rows.
function differences(a, b, prefix = '', result = []) {
  const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const path = prefix + key;
    const before = has(a, key) ? a[key] : undefined;
    const after = has(b, key) ? b[key] : undefined;
    if (same(before, after)) continue;
    if ((object(before) && Object.keys(before).length) || (object(after) && Object.keys(after).length)) {
      differences(before ?? {}, after ?? {}, path + '.', result);
    } else result.push({ path, before, after });
  }
  return result;
}

function pendingChanges() {
  const edits = differences(state.cfg, draft).filter(edit =>
    !invalid.has(edit.path) && !(invalid.has('overrides') && edit.path.startsWith('overrides.')));
  for (const path of invalid) {
    edits.push({ path, before: get(state.cfg, path), invalid: true });
  }
  return edits;
}

function showChanges(edits) {
  const recent = !edits.length && lastSave.length;
  const items = recent ? lastSave : edits;
  const button = $('review');
  button.disabled = !items.length;
  if (!items.length) button.setAttribute('aria-expanded', 'false');
  $('review-title').textContent = t(recent ? 'recent' : items.length ? 'review' : 'unchanged');
  $('count').textContent = items.length || '';
  $('after').textContent = t(recent ? 'saved' : 'after');
  $('comparison').hidden = button.getAttribute('aria-expanded') !== 'true';
  $('changes').replaceChildren();
  if ($('comparison').hidden) return;
  for (const item of items) {
    const tr = element('tr', $('changes'));
    const title = element('th', tr);
    title.scope = 'row';
    const key = item.path.replace(/^overrides\./, '');
    if (label(key) !== key) element('span', title).textContent = label(key);
    element('code', title).textContent = item.path;
    for (const side of ['before', 'after']) {
      const invalidValue = item.invalid && side === 'after';
      const td = element('td', tr, invalidValue ? 'invalid' : '');
      element('code', td).textContent = invalidValue ? t('invalid') :
        item[side] === undefined ? t('unset') : JSON.stringify(item[side]);
    }
  }
}

function parse(option, input) {
  switch (option.type) {
    case 'boolean': return input.checked;
    case 'array':
    case 'object': {
      const value = JSON.parse(input.value);
      if (option.type === 'array') {
        if (!Array.isArray(value) || value.some(v => typeof v !== 'string')) throw Error();
      } else if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error();
      return value;
    }
    case 'integer':
    case 'number': {
      const value = input.valueAsNumber;
      if (!Number.isFinite(value) || (option.type === 'integer' && !Number.isSafeInteger(value))) throw Error();
      if (value < option.min || value > option.max) throw Error();
      return value;
    }
    case 'string':
      if (['input', 'output'].includes(option.path) && !input.value.trim()) throw Error();
      return input.value;
    default: return input.value;
  }
}

function edit({ option, input }) {
  const path = option.path;
  let value;
  try {
    value = parse(option, input);
  } catch {
    invalid.add(path);
    updateStatus();
    filter();
    return;
  }
  invalid.delete(path);
  const preset = state.profiles[draft.strength ?? state.strength];
  if (has(draft.overrides, path) ||
      (has(preset, path) && same(value, option.default) && !same(value, preset[path]))) {
    override(path, value);
  } else {
    set(draft, path, value);
  }
  preview(180);
}

function cancelPreview() {
  ++requestId;
  clearTimeout(timer);
  checking = false;
  previewError = null;
}

function preview(delay, revertedPath) {
  cancelPreview();
  const id = requestId;
  checking = true;
  notice(null);
  updateStatus();
  timer = setTimeout(async () => {
    try {
      const response = await request('/api/resolve', draft);
      if (id !== requestId) return;
      resolved = response.resolved;
      inactive = response.inactive;
      checking = false;
      refresh(false, revertedPath);
    } catch (error) {
      if (id !== requestId) return;
      checking = false;
      previewError = error;
      notice(error);
      updateStatus();
      filter();
    }
  }, delay);
}

async function save() {
  if ($('save').disabled) return;
  busy = 'saving';
  updateStatus();
  try {
    const result = await request('/api/config', draft, { 'x-config-revision': state.revision });
    lastSave = differences(state.cfg, draft);
    state.cfg = copy(draft);
    state.revision = result.revision;
    state.strength = result.resolved.strength;
    state.i18n = dictionary;
    state.resolved = resolved = result.resolved;
    state.inactive = inactive = result.inactive;
    notice(null);
    $('modified').checked = false;
    refresh(true);
  } catch (error) {
    if (error.status === 409) {
      conflict = true;
      notice(null);
    } else notice(error);
  } finally {
    busy = '';
    updateStatus();
    if (conflict) $('reload').focus();
    if (!$('notice').hidden) $('notice').scrollIntoView({ block: 'center' });
  }
}

function restore(snapshot) {
  cancelPreview();
  ++localeId;
  state = snapshot;
  draft = copy(state.cfg);
  resolved = state.resolved;
  inactive = state.inactive;
  dictionary = state.i18n;
  language = resolved.locale;
  invalid.clear();
  notice(null);
  $('modified').checked = false;
  translate(true);
}

function undo() {
  if (busy || !window.confirm(t('undoConfirm'))) return;
  restore(state);
}

async function reload() {
  if (busy || (pendingChanges().length && !window.confirm(t('reloadConfirm')))) return;
  busy = 'reloading';
  updateStatus();
  try {
    // Keep the local copy until the complete replacement has been read.
    const next = await request('/api/state');
    conflict = false;
    lastSave = [];
    restore(next);
  } catch (error) {
    notice(error);
  } finally {
    busy = '';
    updateStatus();
    if (!conflict) $('locale').focus();
  }
}

function exportProject() {
  if ($('export').disabled) return;
  const bytes = JSON.stringify(draft, null, 2) + '\n';
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/json' }));
  const link = element('a', document.body);
  link.download = state.path.split(/[\\/]/).pop() || 'sah.config.json';
  link.href = url;
  try { link.click(); } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function createGroup(key) {
  const button = element('button', $('groups'));
  button.onclick = () => {
    active = key;
    filter();
    $('groups').scrollIntoView({ block: 'nearest' });
  };
  const group = { button, name: element('span', button), count: element('small', button) };
  if (key !== 'all') {
    group.section = element('section', $('fields'), 'card');
    const head = element('div', group.section, 'section');
    group.title = element('h2', head);
    group.total = element('small', head);
  }
  groups.set(key, group);
  return group;
}

function createField(option) {
  const { path, type } = option;
  const prefix = path.split('.')[0];
  const key = ['input', 'output', 'target'].includes(prefix) ? 'project' : prefix;
  const group = groups.get(key) || createGroup(key);
  const root = element('div', group.section, 'row ' + type);
  const description = element('div', root);
  const name = element('div', description, 'name');
  const caption = element('label', name);
  const reset = element('button', name);
  reset.onclick = () => revert(path);
  element('code', description).textContent = path;
  const scope = element('small', description, 'scope');
  const control = element('div', root, 'control');
  const tag = type === 'enum' ? 'select' : ['array', 'object'].includes(type) ? 'textarea' : 'input';
  const input = element(tag, control);
  input.id = caption.htmlFor = 'option-' + path;
  reset.setAttribute('aria-controls', input.id);
  if (tag === 'input') {
    input.type = type === 'boolean' ? 'checkbox' : type === 'string' ? 'text' : 'number';
    if (input.type === 'number') {
      input.step = type === 'integer' ? '1' : 'any';
      if (option.min !== undefined) input.min = option.min;
      if (option.max !== undefined) input.max = option.max;
    }
  }
  if (tag === 'textarea') input.spellcheck = false;
  const error = element('small', control);
  error.id = 'error-' + path;
  input.setAttribute('aria-describedby', error.id);
  const row = { group, root, caption, reset, option, input, error, scope };
  rows.set(path, row);
  input.oninput = () => edit(row);
}

function populate(select, option) {
  const path = option.path;
  const enums = dictionary.enums;
  const names = enums[path] || enums[path.split('.').pop()] || enums[path.slice(0, path.lastIndexOf('.'))] || {};
  select.replaceChildren(...option.enum.map(value => new Option(names[value] || value, value)));
}

function translate(force = false) {
  document.documentElement.lang = { ZH_CN: 'zh-CN', TW_ZH: 'zh-TW', Eng: 'en' }[language];
  document.title = 'WebVM · ' + t('title');
  for (const el of document.querySelectorAll('[data-i]')) el.textContent = t(el.dataset.i);
  $('search').placeholder = t('search');
  $('search').setAttribute('aria-label', t('search'));
  $('locale').setAttribute('aria-label', label('locale'));
  $('groups').setAttribute('aria-label', t('groups'));
  populate($('locale'), { path: 'locale', enum: locales });
  $('locale').value = language;
  $('strength-label').textContent = label('strength');
  for (const button of $('strength').children) button.textContent = dictionary.enums.strength[button.value] || button.value;
  for (const [key, group] of groups) {
    group.name.textContent = t(key);
    if (group.title) group.title.textContent = t(key);
  }
  for (const [path, row] of rows) {
    row.caption.textContent = label(path);
    row.reset.textContent = t('reset');
    row.reset.setAttribute('aria-label', t('reset') + ' · ' + label(path));
    if (row.option.type === 'enum') populate(row.input, row.option);
  }
  refresh(force);
}

async function changeLocale() {
  const next = $('locale').value;
  const id = ++localeId;
  busy = 'reloading';
  updateStatus();
  try {
    const data = await request('/api/i18n?locale=' + encodeURIComponent(next));
    if (id !== localeId) return;
    language = next;
    dictionary = data;
    set(draft, 'locale', (state.cfg.locale ?? state.i18n.locale) === next ? state.cfg.locale : next);
    translate();
  } catch (error) {
    if (id !== localeId) return;
    $('locale').value = language;
    notice(error);
  } finally {
    busy = '';
    updateStatus();
  }
}

function filter() {
  const search = $('search').value.trim().toLowerCase();
  const modified = $('modified').checked;
  for (const group of groups.values()) group.size = 0;
  for (const [path, row] of rows) {
    const match = (!modified || changed(path)) && (path + ' ' + row.caption.textContent).toLowerCase().includes(search);
    if (match) {
      row.group.size++;
      groups.get('all').size++;
    }
    row.root.hidden = !match || (active !== 'all' && row.group !== groups.get(active));
  }
  for (const [key, group] of groups) {
    group.count.textContent = group.size;
    group.button.setAttribute('aria-current', String(active === key));
    if (group.section) {
      group.total.textContent = group.size;
      group.section.hidden = !group.size || (active !== 'all' && active !== key);
    }
  }
  $('empty').hidden = groups.get(active).size > 0;
}

// Inspect raw values rather than the merged configuration. Changing the
// preset must not pin its other values in the user's project file.
function migrations() {
  const items = [];
  for (const { path, scope, aliases } of state.schema.options) {
    if (scope !== 'legacy' && !aliases) continue;
    for (const explicit of [false, true]) {
      const value = explicit ? draft.overrides?.[path] : get(draft, path);
      if (value === undefined) continue;
      if (scope === 'legacy' || has(aliases, value)) items.push({ path, explicit, next: aliases?.[value] });
    }
  }
  return items;
}

function migrate() {
  if ($('migrate').disabled) return;
  for (const { path, explicit, next } of migrations()) {
    if (explicit) override(path, next);
    else if (next !== undefined && Object.values(state.profiles).some(profile => has(profile, path))) {
      set(draft, path, undefined);
      if (!has(draft.overrides, path)) override(path, next);
    } else set(draft, path, next);
  }
  preview(0);
}

function updateStatus() {
  const edits = pendingChanges();
  const pending = edits.length > 0;
  const blocked = invalid.size > 0 || !!previewError;
  const items = migrations();
  $('legacy').hidden = !items.length;
  $('migrate').disabled = !!busy || checking || blocked;
  $('legacyCount').textContent = t('legacyList') + ' (' + items.length + ')';
  $('legacyPaths').replaceChildren();
  for (const { path, explicit, next } of items) {
    element('li', $('legacyPaths')).textContent = (explicit ? 'overrides.' : '') + path +
      ' · ' + (next ?? dictionary.scope.legacy);
  }
  $('app').inert = !!busy;
  $('locale').disabled = !!busy;
  $('save').disabled = !pending || blocked || !!busy || checking || conflict;
  $('export').disabled = blocked || !!busy || checking;
  $('undo').disabled = !pending || !!busy;
  $('conflict').hidden = !conflict;
  $('status').textContent = busy ? t(busy) : blocked ? t('invalid') : checking ? t('checking') :
    pending ? t('pending') : lastSave.length ? t('saved') : '';
  $('status').classList.toggle('pending', pending);
  showChanges(edits);
  for (const [path, row] of rows) {
    row.reset.hidden = !changed(path);
    row.root.classList.toggle('modified', !row.reset.hidden);
    const { type, min, max } = row.option;
    const range = min !== undefined && max !== undefined ? ' (' + min + ' – ' + max + ')' : '';
    const serverError = path === 'overrides' && previewError?.message.startsWith('overrides.');
    row.error.textContent = invalid.has(path) ? t(type) + range : serverError ? previewError.message : '';
    row.input.setAttribute('aria-invalid', String(!!row.error.textContent));
  }
  for (const button of $('strength').children) {
    button.setAttribute('aria-pressed', String(button.value === (draft.strength ?? state.strength)));
  }
}

function refresh(force = false, revertedPath) {
  for (const [path, { input, option, scope }] of rows) {
    scope.textContent = inactive[path] ? t('inactive') + ' · ' + inactive[path] : dictionary.scope[option.scope];
    const editing = document.activeElement === input && ['number', 'text', 'textarea'].includes(input.type);
    if (invalid.has(path) || (!force && path !== revertedPath && editing)) continue;
    const value = path === 'overrides' ? draft.overrides || {} : get(resolved, path);
    if (option.type === 'boolean') input.checked = value;
    else input.value = typeof value === 'object' ? JSON.stringify(value, null, 2) : value;
  }
  updateStatus();
  filter();
}

async function boot() {
  state = await request('/api/state');
  $('file').textContent = state.path;
  createGroup('all');
  for (const option of state.schema.options) {
    if (option.scope === 'legacy') continue;
    if (option.path === 'strength') {
      for (const value of option.enum) {
        const button = element('button', $('strength'));
        button.value = value;
        button.onclick = () => {
          set(draft, 'strength', value === state.strength ? state.cfg.strength : value);
          preview(0);
        };
      }
    } else if (!['locale', 'version'].includes(option.path)) createField(option);
  }
  $('search').oninput = $('modified').onchange = () => {
    active = 'all';
    filter();
  };
  $('locale').onchange = changeLocale;
  $('save').onclick = save;
  $('migrate').onclick = migrate;
  $('review').onclick = () => {
    const button = $('review');
    button.setAttribute('aria-expanded', String(button.getAttribute('aria-expanded') !== 'true'));
    showChanges(pendingChanges());
  };
  $('export').onclick = exportProject;
  $('undo').onclick = undo;
  $('reload').onclick = reload;
  window.addEventListener('beforeunload', event => {
    if (!pendingChanges().length) return;
    event.preventDefault();
    event.returnValue = '';
  });
  restore(state);
  $('app').hidden = false;
}

boot().catch(notice);
