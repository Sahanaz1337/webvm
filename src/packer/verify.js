'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MANIFEST = 'sah-manifest.json';
const READ_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);

function openFile(file) {
  if (!fs.lstatSync(file).isFile()) throw new Error('Expected a regular file: ' + file);
  return fs.openSync(file, READ_FLAGS);
}

// The packer and verifier are synchronous, so they can reuse one bounded read buffer.
const chunk = Buffer.allocUnsafe(64 * 1024);
function hashFile(file) {
  const fd = openFile(file);
  try {
    const hash = createHash('sha256');
    let bytes;
    while ((bytes = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      hash.update(chunk.subarray(0, bytes));
    }
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

function readManifest(root) {
  const file = path.join(root, MANIFEST);
  const fd = openFile(file);
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(fd, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error instanceof SyntaxError) throw new SyntaxError('Invalid JSON in ' + file);
    throw error;
  } finally {
    fs.closeSync(fd);
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new TypeError('Expected a path-to-SHA-256 object in ' + file);
  }
  for (const [name, digest] of Object.entries(manifest)) {
    if (name === MANIFEST || /[\\\0]/.test(name) || /^[a-z]:/i.test(name) ||
        name.split('/').some(part => !part || part === '.' || part === '..')) {
      throw new TypeError('Invalid manifest path: ' + JSON.stringify(name));
    }
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/i.test(digest)) {
      throw new TypeError('Invalid SHA-256 for ' + JSON.stringify(name));
    }
  }
  return manifest;
}

// Only open files discovered in the output tree. Manifest keys are comparison labels.
function collectFiles(dir, prefix = '', files = new Map()) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const name = prefix + entry.name;
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(file, name + '/', files);
    else if (!entry.isFile()) throw new Error('Unsupported link or special file: ' + file);
    else if (name !== MANIFEST) files.set(name, file);
  }
  return files;
}

function verifyManifest(directory, { strict = false } = {}) {
  if (typeof strict !== 'boolean') throw new TypeError('strict must be a boolean');
  const root = path.resolve(directory);
  if (!fs.lstatSync(root).isDirectory()) throw new Error('Expected a directory: ' + root);
  const expected = readManifest(root);
  const actual = collectFiles(root);
  const missing = [];
  const changed = [];
  let checked = 0;
  for (const name of Object.keys(expected).sort()) {
    if (!actual.has(name)) {
      missing.push(name);
      continue;
    }
    if (hashFile(actual.get(name)) !== expected[name].toLowerCase()) changed.push(name);
    checked++;
    actual.delete(name);
  }
  const extra = [...actual.keys()].sort();
  const ok = !missing.length && !changed.length && (!strict || !extra.length);
  return { ok, checked, missing, changed, extra };
}

module.exports = { verifyManifest, hashFile };
