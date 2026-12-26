'use strict';

// Measure a new Node process for every build. Fixture generation, cleanup and
// independent output checks are outside the timed interval. OS caches stay warm.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { parseArgs } = require('node:util');

const { values } = parseArgs({
  options: {
    project: { type: 'string', default: path.resolve(__dirname, '..') },
    baseline: { type: 'string' },
    runs: { type: 'string', default: '7' },
    help: { type: 'boolean', short: 'h' }
  }
});
if (values.help) {
  console.log('node scripts/benchmark.js [--project <checkout>] [--baseline <checkout>] [--runs 1..100]');
  process.exit(0);
}
if (!/^(?:[1-9]\d?|100)$/.test(values.runs)) {
  console.error('Expected --runs 1..100');
  process.exit(1);
}
const runs = Number(values.runs);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const manifestName = 'sah-manifest.json';

function makeFixture(root) {
  const files = new Map();
  function add(name, data) {
    const file = path.join(root, 'dist', name);
    const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    files.set(name, bytes);
  }
  add('index.html', '<!doctype html><meta charset="utf-8"><title>静态站点</title>\r\n');
  for (let i = 0; i < 32; i++) {
    add('pages/' + i + '.html', '<!doctype html><title>页面 ' + i + '</title><script src="../js/' + i + '.js"></script>');
    add('js/' + i + '.js', 'const page = ' + i + ';\r\n' + 'console.log(page);\r\n'.repeat(128));
    add('styles/' + i + '.css', '.page-' + i + ' { color: #3054ca; }\n');
    add('assets/样本-' + i + '.bin', Buffer.alloc(32 * 1024, i));
  }
  add('assets/large.bin', Buffer.alloc(8 * 1024 * 1024, Buffer.from([0, 13, 10, 255])));
  const names = [...files.keys()].sort();
  const hashes = Object.fromEntries(names.map(name => [name, sha256(files.get(name))]));
  const bytes = [...files.values()].reduce((total, data) => total + data.length, 0);
  return { files, names, hashes, info: { files: files.size, bytes, digest: sha256(JSON.stringify(hashes)) } };
}

function checkOutput(dir, input, manifest) {
  const names = [];
  function visit(relative) {
    for (const entry of fs.readdirSync(path.join(dir, relative), { withFileTypes: true })) {
      const name = path.posix.join(relative, entry.name);
      if (entry.isDirectory()) visit(name);
      else {
        assert.ok(entry.isFile(), 'Expected a regular file: ' + name);
        names.push(name);
      }
    }
  }
  visit('');
  const expected = manifest ? [...input.names, manifestName].sort() : input.names;
  assert.deepEqual(names.sort(), expected, 'Unexpected output file set');
  for (const [name, bytes] of input.files) {
    assert.ok(fs.readFileSync(path.join(dir, name)).equals(bytes), 'Output differs: ' + name);
  }
  if (manifest) {
    const actual = JSON.parse(fs.readFileSync(path.join(dir, manifestName), 'utf8'));
    assert.deepEqual(actual, input.hashes, 'Manifest differs from fixture hashes');
  }
}

function runOnce(cli, root, input, manifest) {
  const config = { strength: 'off', input: 'dist', output: 'site' };
  if (manifest) config.overrides = { 'shell.enabled': true, 'shell.integrity.enabled': true };
  fs.writeFileSync(path.join(root, 'sah.config.json'), JSON.stringify(config));
  const output = path.join(root, config.output);
  fs.rmSync(output, { recursive: true, force: true });

  const start = performance.now();
  const result = spawnSync(process.execPath, [cli, 'build', '--json'], {
    cwd: root, encoding: 'utf8', timeout: 120000, windowsHide: true
  });
  const ms = performance.now() - start;
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Build failed: ' + (result.stderr + result.stdout));
  const report = JSON.parse(result.stdout);
  assert.equal(report.strength, 'off');
  assert.equal(report.transformed, 0);
  assert.equal(report.files, input.files.size);
  checkOutput(output, input, manifest);
  return Number(ms.toFixed(3));
}

function summarize(samplesMs) {
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { medianMs: Number(median.toFixed(3)), samplesMs };
}

function target(label, dir) {
  const cli = path.resolve(dir, 'bin', 'sah-pack.js');
  const { version } = JSON.parse(fs.readFileSync(path.resolve(dir, 'package.json'), 'utf8'));
  fs.accessSync(cli, fs.constants.R_OK);
  return { label, version, cli, off: [], manifest: [] };
}

const targets = [target('project', values.project)];
if (values.baseline !== undefined) targets.unshift(target('baseline', values.baseline));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm-benchmark-'));
try {
  const input = makeFixture(root);
  // Alternate order to reduce the effect of one target always running first.
  for (let i = 0; i < runs; i++) {
    for (const mode of i % 2 ? ['manifest', 'off'] : ['off', 'manifest']) {
      for (const item of i % 2 ? [...targets].reverse() : targets) {
        item[mode].push(runOnce(item.cli, root, input, mode === 'manifest'));
      }
    }
  }
  const results = targets.map(({ label, version, off, manifest }) => ({
    label, version, off: summarize(off), offWithManifest: summarize(manifest)
  }));
  console.log(JSON.stringify({
    node: process.version, platform: process.platform, arch: process.arch,
    runsPerMode: runs, timing: 'fresh CLI process, build --json, OS cache retained',
    input: input.info, outputsVerified: true, results
  }, null, 2));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
