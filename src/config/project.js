'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const template = path.resolve(__dirname, '../../root/sahanaz1337/sah.config.full.json');
function readProject(file, optional = false) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (optional && error.code === 'ENOENT') return { cfg: {}, revision: 'new' };
    throw error;
  }
  try {
    const cfg = JSON.parse(text.replace(/^\uFEFF/, ''));
    return { cfg, revision: crypto.createHash('sha256').update(text).digest('hex') };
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
  if (readProject(file, true).revision !== revision) {
    throw Object.assign(new Error('Configuration changed on disk. Reload before saving.'), { status: 409 });
  }
  const text = JSON.stringify(cfg, null, 2) + '\n';
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return crypto.createHash('sha256').update(text).digest('hex');
}
module.exports = { readProject, initProject, writeProject };
