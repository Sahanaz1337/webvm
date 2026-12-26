'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pack } = require('..');
const fixed = require('./language-fixtures');

function script(dir, file) {
  return new vm.Script(fs.readFileSync(path.join(dir, file), 'utf8'), { filename: file });
}

// A VM running on a busy host can be paused between any two clock reads.
// Use a logical clock instead of depending on the real scheduler or sleep().
function stalledRealm(files, jumpMs) {
  let clock = 10000;
  const performance = { now() { clock += jumpMs; return clock; } };
  const context = vm.createContext({ TextEncoder, TextDecoder, atob, btoa, performance });
  for (const file of files) file.runInContext(context, { timeout: 5000 });
  return context;
}

function observeStalls(files, example, jumpMs) {
  const ctx = stalledRealm(files, jumpMs);
  if (example.name === 'division') {
    // Keep the whole sequence in one realm. A pause must not taint later calls.
    return example.cases.map(([expr]) => vm.runInContext(expr, ctx, { timeout: 5000 }));
  }
  const original = vm.runInContext('eval', ctx);
  const token = {};
  const calls = [];
  ctx.eval = function (text) { calls.push([text, this === undefined]); return token; };
  let sameObject;
  try { sameObject = ctx.subject(9) === token; }
  finally { ctx.eval = original; }
  return { sameObject, calls, restored: ctx.subject(9) };
}

for (const strength of ['off', 'basic', 'standard', 'strong', 'max']) {
  test(strength + ' preserves JS results across scheduling pauses', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm-pauses-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const input = path.join(root, 'src'), output = path.join(root, 'out');
    fs.mkdirSync(input);
    const examples = fixed.filter(f => f.name === 'division' || f.name === 'direct-eval');
    assert.equal(examples.length, 2);
    for (const { name, source } of examples) {
      fs.writeFileSync(path.join(input, name + '.js'), 'globalThis.subject = ' + source + ';\n');
    }
    const { generated } = pack({ input, output, config: { strength }, strict: true });
    const helpers = generated.filter(f => f.endsWith('.js')).map(f => script(output, f));
    for (const example of examples) {
      const file = example.name + '.js';
      const raw = script(input, file), built = script(output, file);
      for (const jumpMs of [0, 25, 5000]) {
        await t.test(example.name + ' / clock step ' + jumpMs + ' ms', () => {
          const expected = observeStalls([raw], example, jumpMs);
          if (example.name === 'division') assert.deepEqual(expected, example.cases.map(([, value]) => value));
          else assert.deepEqual(expected, { sameObject: true, calls: [['price+fee', true]], restored: 11 });
          assert.deepEqual(observeStalls([...helpers, built], example, jumpMs), expected);
        });
      }
    }
  });
}
