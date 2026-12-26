'use strict';

// Time the same business functions in independent JS realms. No preset overrides.
// For very short functions, avoid crossing a realm boundary on every invocation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');
const { parseArgs } = require('node:util');
const { pack } = require('..');
const { presets } = require('../root/sahanaz1337/sah.profiles.json');

const { values } = parseArgs({ options: {
  runs: { type: 'string', default: '7' },
  count: { type: 'string', default: '1000' }
} });
const runs = Number(values.runs), count = Number(values.count);
assert.ok(Number.isInteger(runs) && runs >= 1 && runs <= 100, '--runs must be 1..100');
assert.ok(Number.isInteger(count) && count >= 1 && count <= 100000, '--count must be 1..100000');
const warmup = 100;
const source = [
  'globalThis.invoice = function invoice(o) { return o.qty * o.price - o.discount; };',
  'globalThis.quote = async function quote(p) { const n = await p; return n + 4; };',
  'globalThis.sequence = function* sequence(n) { yield n; return n + 1; };',
  'globalThis.loop = function loop(n) { let total = 0; for (let i = 0; i < n; i++) total += i; return total; };',
  'globalThis.power = function power(a,b) { return a ** b; };',
  'globalThis.shipping = function shipping(price, qty) {',
  '  const amount = price * qty;',
  '  let fee = 6;',
  '  if (amount >= 100) fee = 0;',
  '  else if (amount >= 60) fee = 3;',
  '  if (qty > 4) fee += 2;',
  '  return amount + fee;',
  '};'
].join('\n');

const reference = {
  invoice: i => 4 * i - 2,
  quote: i => i + 4,
  sequence: i => 2 * i + 1,
  loop: i => (i % 10 + 1) * (i % 10) / 2,
  power: i => (i % 11) ** 3,
  shipping: i => {
    const units = 1 + i % 6, subtotal = units * (i % 80);
    return subtotal + (subtotal < 60 ? 6 : subtotal < 100 ? 3 : 0) + (units > 4 ? 2 : 0);
  }
};

async function batch(name, n) {
  let sum = 0;
  switch (name) {
    case 'invoice': {
      const item = { qty: 4, price: 20, discount: 2 };
      for (let i = 0; i < n; i++) { item.price = i; sum += invoice(item); }
      break;
    }
    case 'quote':
      for (let i = 0; i < n; i++) sum += await quote(i);
      break;
    case 'sequence':
      for (let i = 0; i < n; i++) {
        const it = sequence(i);
        sum += it.next().value + it.next().value;
      }
      break;
    case 'loop':
      for (let i = 0; i < n; i++) sum += loop(i % 10 + 1);
      break;
    case 'power':
      for (let i = 0; i < n; i++) sum += Number(power(BigInt(i % 11), 3n));
      break;
    case 'shipping':
      for (let i = 0; i < n; i++) sum += shipping(i % 80, 1 + i % 6);
      break;
  }
  return sum;
}

function prepare(root, strength) {
  const context = vm.createContext({ TextEncoder, TextDecoder, atob, btoa });
  const input = path.join(root, 'input');
  const native = strength === 'native';
  const output = native ? input : path.join(root, strength);
  const build = native ? null : pack({ input, output, config: { strength }, strict: true });
  const routes = Object.fromEntries(Object.keys(reference).map(key => [key, 'native']));
  if (build) {
    for (const fn of build.coverage.functions) routes[fn.name] = fn.status;
  }
  const scripts = (build?.generated || []).filter(file => file.endsWith('.js'));
  for (const file of [...scripts, 'orders.js']) {
    vm.runInContext(fs.readFileSync(path.join(output, file), 'utf8'), context, { filename: file, timeout: 10000 });
  }
  const run = vm.runInContext('(' + batch.toString() + ')', context);
  return { strength, routes, run, medianMs: {}, samplesMs: {} };
}

function median(samples) {
  const sorted = samples.slice().sort((a, b) => a - b);
  return Number(((sorted[(samples.length - 1) >> 1] + sorted[samples.length >> 1]) / 2).toFixed(5));
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm-profiles-bench-'));
  try {
    fs.mkdirSync(path.join(root, 'input'));
    fs.writeFileSync(path.join(root, 'input', 'orders.js'), source);
    const targets = ['native', ...Object.keys(presets)].map(s => prepare(root, s));
    for (const [key, expected] of Object.entries(reference)) {
      const total = n => Array.from({ length: n }, (_, i) => expected(i)).reduce((a, b) => a + b, 0);
      const cold = total(warmup), check = total(count);
      for (const target of targets) {
        assert.equal(await target.run(key, warmup), cold, target.strength + '/' + key + ' warmup');
        target.samplesMs[key] = [];
      }
      for (let round = 0; round < runs; round++) {
        for (let index = 0; index < targets.length; index++) {
          const target = targets[(round + index) % targets.length];
          const start = performance.now();
          const actual = await target.run(key, count);
          const ms = performance.now() - start;
          assert.equal(actual, check, target.strength + '/' + key + ' round ' + round);
          target.samplesMs[key].push(Number(ms.toFixed(5)));
        }
      }
      for (const target of targets) target.medianMs[key] = median(target.samplesMs[key]);
    }
    const results = targets.map(({ strength, routes, medianMs, samplesMs }) => ({ strength, routes, medianMs, samplesMs }));
    console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch,
      warmup, runs, count, results }, null, 2));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
