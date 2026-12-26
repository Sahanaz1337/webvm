'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { verifyManifest, hashFile } = require('../src/packer/verify');
const { pack } = require('../src/packer');

const digest = value => createHash('sha256').update(value).digest('hex');
const valid = { ok: true, checked: 0, missing: [], changed: [], extra: [] };

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm verify '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const output = path.join(root, 'site');
  fs.mkdirSync(output);
  const manifest = path.join(output, 'sah-manifest.json');
  const write = values => fs.writeFileSync(manifest, JSON.stringify(values));
  return { root, output, manifest, write };
}

test('a real pack verifies nested resources, Unicode, empty files and a nested manifest', t => {
  const { root, output } = fixture(t);
  const input = path.join(root, 'dist');
  fs.mkdirSync(path.join(input, '资源'), { recursive: true });
  fs.writeFileSync(path.join(input, 'index.html'), '<body>ok</body>');
  fs.writeFileSync(path.join(input, '资源', 'sah-manifest.json'), '{}');
  fs.writeFileSync(path.join(input, '资源', 'empty'), '');
  fs.writeFileSync(path.join(input, '资源', 'a b.bin'), Buffer.from([0, 255, 1]));
  const config = { strength: 'off', overrides: { 'shell.enabled': true, 'shell.integrity.enabled': true } };
  pack({ input, output, config });
  assert.deepEqual(verifyManifest(output, { strict: true }), { ...valid, checked: 4 });
});

test('missing, changed and extra files are reported in stable order without rewriting files', t => {
  const { output, manifest, write } = fixture(t);
  const expected = digest('expected');
  write({ z: expected, b: expected, 'sub/gone': expected, a: expected, ok: expected.toUpperCase() });
  const original = fs.readFileSync(manifest);
  for (const name of ['z', 'a', 'extra-z', 'extra-a']) fs.writeFileSync(path.join(output, name), 'actual');
  fs.writeFileSync(path.join(output, 'ok'), 'expected');
  assert.deepEqual(verifyManifest(output), {
    ok: false, checked: 3, missing: ['b', 'sub/gone'], changed: ['a', 'z'], extra: ['extra-a', 'extra-z']
  });
  assert.deepEqual(fs.readFileSync(manifest), original);
  assert.equal(fs.readFileSync(path.join(output, 'z'), 'utf8'), 'actual');
});

test('empty manifests are valid and only strict verification fails on extra files alone', t => {
  const { output, write } = fixture(t);
  write({});
  assert.deepEqual(verifyManifest(output), valid);
  fs.writeFileSync(path.join(output, 'notes.md'), 'notes');
  assert.deepEqual(verifyManifest(output), { ...valid, extra: ['notes.md'] });
  assert.deepEqual(verifyManifest(output, { strict: true }), { ...valid, ok: false, extra: ['notes.md'] });
});

test('hashing multiple chunks preserves partial tails and zero-length inputs', t => {
  const { output } = fixture(t);
  const file = path.join(output, 'asset.bin');
  for (const size of [65536, 65537, 3 * 1024 * 1024 + 5, 1, 0]) {
    const data = Buffer.alloc(size, 'content');
    fs.writeFileSync(file, data);
    assert.equal(hashFile(file), digest(data));
  }
});

test('missing or malformed manifests produce actionable errors', t => {
  const { output, manifest, write } = fixture(t);
  assert.throws(() => verifyManifest(output), /sah-manifest\.json/);
  fs.writeFileSync(manifest, '{');
  assert.throws(() => verifyManifest(output), /Invalid JSON/);
  for (const bad of [[], 1, null, 'text']) {
    write(bad);
    assert.throws(() => verifyManifest(output), /path-to-SHA-256 object/);
  }
  for (const bad of ['abc', 'g'.repeat(64), 0, null]) {
    write({ 'file.js': bad });
    assert.throws(() => verifyManifest(output), /Invalid SHA-256.*file\.js/);
  }
});

test('only canonical relative names are accepted, excluding the root manifest', t => {
  const { output, write } = fixture(t);
  for (const key of ['', '.', '..', '../file', 'a/../x', './x', '/x', 'x/', 'x//y', 'a\\b',
    'C:/file', 'D:file', 'foo\0bar', 'sah-manifest.json']) {
    write({ [key]: digest('x') });
    assert.throws(() => verifyManifest(output), /Invalid manifest path/);
  }
});

test('a linked directory is never traversed, including at the root', t => {
  const { root, output, write } = fixture(t);
  write({});
  const linkedRoot = path.join(root, 'alias');
  fs.symlinkSync(output, linkedRoot, 'junction');
  assert.throws(() => verifyManifest(linkedRoot), /Expected a directory/);
  fs.symlinkSync(root, path.join(output, 'nested'), 'junction');
  assert.throws(() => verifyManifest(output), /Unsupported link/);
});

test('a linked file is rejected as either an asset or a manifest', t => {
  const { root, output, manifest } = fixture(t);
  const target = path.join(root, 'copy.json');
  fs.writeFileSync(target, '{}');
  try {
    fs.symlinkSync(target, manifest, 'file');
  } catch (error) {
    if (error.code === 'EPERM' && process.platform === 'win32') return t.skip('File symlinks require Windows privileges');
    throw error;
  }
  assert.throws(() => verifyManifest(output), /regular file/);
  assert.throws(() => hashFile(manifest), /regular file/);
});
