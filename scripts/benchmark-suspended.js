'use strict';

// Compare two checkouts in fresh realms on one machine. Timings exclude
// packaging, warm-up, result checks, and file operations.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');
const { parseArgs } = require('node:util');

const { values } = parseArgs({ options: {
  baseline: { type: 'string' },
  runs: { type: 'string', default: '7' },
  count: { type: 'string', default: '1000' }
} });
const count = Number(values.count), runs = Number(values.runs);
assert.ok(Number.isInteger(count) && count >= 1 && count <= 100000, '--count must be 1..100000');
assert.ok(Number.isInteger(runs) && runs >= 1 && runs <= 100, '--runs must be 1..100');

function build(root, dir, label) {
  const { pack } = require(path.resolve(dir));
  const input = path.join(root, 'source'), output = path.join(root, label);
  const config = { strength: 'off', overrides: {
    'vm.enabled': true, 'vm.coverage': 1, 'vm.scoreThreshold': 0, 'vm.nested.enabled': true,
    'defense.enabled': false, 'detectors.mode': 'off'
  } };
  const { coverage } = pack({ input, output, config, strict: true, failOnFallback: true });
  assert.deepEqual([coverage.nested, coverage.single], [1, 1]);
  const context = vm.createContext({ TextEncoder, TextDecoder, atob, btoa });
  for (const file of ['sah-runtime.js', 'tasks.js']) {
    vm.runInContext(fs.readFileSync(path.join(output, file), 'utf8'), context);
  }
  return { label, context, samples: { async: [], generator: [] } };
}

async function measure(ctx, task, n) {
  let total = 0;
  const start = performance.now();
  if (task === 'async') {
    for (let i = 0; i < n; i++) total += await ctx.quote(i);
  } else {
    for (let i = 0; i < n; i++) {
      const it = ctx.sequence(i);
      total += it.next().value + it.next().value;
    }
  }
  const duration = performance.now() - start;
  assert.equal(total, task === 'async' ? n * (n - 1) / 2 + 4 * n : n * n);
  return Number(duration.toFixed(3));
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm-suspended-'));
  try {
    fs.mkdirSync(path.join(root, 'source'));
    fs.writeFileSync(path.join(root, 'source', 'tasks.js'), [
      'async function quote(p) { const n = await p; return n + 4; }',
      'function* sequence(n) { yield n; return n + 1; }'
    ].join('\n'));
    const targets = [build(root, path.resolve(__dirname, '..'), 'project')];
    if (values.baseline) targets.unshift(build(root, values.baseline, 'baseline'));
    const median = v => {
      const sorted = v.slice().sort((a, b) => a - b);
      return Number(((sorted[(runs - 1) >> 1] + sorted[runs >> 1]) / 2).toFixed(3));
    };
    for (const task of ['async', 'generator']) {
      for (const target of targets) await measure(target.context, task, 100);
      for (let i = 0; i < runs; i++) {
        for (const target of i % 2 ? targets.slice().reverse() : targets) {
          target.samples[task].push(await measure(target.context, task, count));
        }
      }
    }
    const results = targets.map(({ label, samples }) => ({
      label, medianMs: { async: median(samples.async), generator: median(samples.generator) }, samples
    }));
    console.log(JSON.stringify({ node: process.version, count, runs, results }, null, 2));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
