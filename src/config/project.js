'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const template = path.resolve(__dirname, '../../root/sahanaz1337/sah.config.full.json');
const revisionOf = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function readSource(file, optional) {
  try {
    const bytes = fs.readFileSync(file);
    return { text: bytes.toString('utf8'), revision: revisionOf(bytes) };
  } catch (error) {
    if (optional && error.code === 'ENOENT') return { text: '{}', revision: 'new' };
    throw error;
  }
}

function readProject(file, optional = false) {
  const { text, revision } = readSource(file, optional);
  try {
    const cfg = JSON.parse(text.replace(/^\uFEFF/, ''));
    return { cfg, revision };
  } catch {
    throw new Error('Invalid JSON in ' + file);
  }
}

function initProject(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // The template's relative schema link only exists inside the package.
  const { $schema, ...config } = readProject(template).cfg;
  try {
    fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n', { flag: 'wx' });
    return true;
  } catch (error) {
    if (error.code === 'EEXIST' && fs.statSync(file).isFile()) return false;
    throw error;
  }
}

function writeProject(file, cfg, revision) {
  function currentText() {
    // Compare the bytes even when another editor has left a partial JSON file.
    const current = readSource(file, true);
    if (current.revision !== revision) {
      throw Object.assign(new Error('Configuration changed on disk. Reload before saving.'), { status: 409 });
    }
    return current.text;
  }
  const previous = currentText();
  const bom = previous.startsWith('\uFEFF') ? '\uFEFF' : '';
  const eol = previous.includes('\r\n') ? '\r\n' : '\n';
  const text = bom + JSON.stringify(cfg, null, 2).replace(/\n/g, eol) + eol;
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 });
    currentText();
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return revisionOf(text);
}
module.exports = { readProject, initProject, writeProject };
