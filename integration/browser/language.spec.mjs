import { expect, test } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pack } from '../../src/packer/index.js';

const groups = [
  {
    title: 'prefix, postfix and assignment expression values',
    sources: {
      previous: 'function previous(n) { return n++; }',
      following: 'function following(n) { return ++n; }',
      increase: 'function increase(n) { return n += 4; }'
    },
    cases: [
      ['previous', [4], 4],
      ['following', [4], 5],
      ['increase', [4], 8],
      ['previous', ['7'], 7],
      ['following', ['7'], 8],
      ['previous', [-0], -0],
      ['following', [], NaN],
      ['increase', ['7'], '74']
    ]
  },
  {
    title: 'bare return, fall-through and missing arguments',
    sources: {
      positive: 'function positive(n) { if (n > 0) return n; }',
      nonnegative: 'function nonnegative(n) { if (n < 0) return; return n; }',
      discard: 'function discard(n) { n++; n += 4; }',
      second: 'function second(a, b) { return b; }',
      sum: 'function sum(a, b) { return a + b; }'
    },
    cases: [
      ['positive', [-1], undefined],
      ['positive', [2], 2],
      ['nonnegative', [-1], undefined],
      ['nonnegative', [0], 0],
      ['discard', [3], undefined],
      ['second', [1], undefined],
      ['second', [1, 0], 0],
      ['second', [1, -0], -0],
      ['sum', [4], NaN],
      ['sum', [4, 0], 4]
    ]
  }
];

async function evaluateFiles(page, folder, files, cases) {
  for (const file of files) await page.addScriptTag({ path: path.join(folder, file) });
  return page.evaluate(inputs => inputs.map(([name, args]) => globalThis[name](...args)), cases);
}

for (const { title, sources, cases } of groups) {
  test('max / ' + title, async ({ page, context }) => {
    const root = mkdtempSync(path.join(tmpdir(), 'webvm-browser-language-'));
    try {
      const input = path.join(root, 'dist');
      const output = path.join(root, 'out');
      mkdirSync(input);
      const files = Object.entries(sources).map(([name, source]) => {
        const file = name + '.js';
        writeFileSync(path.join(input, file), 'globalThis.' + name + ' = ' + source + ';\n');
        return file;
      });
      const result = pack({ input, output, config: { strength: 'max' }, strict: true });
      expect(result.virtualized).toBe(files.length);
      expect(result.coverage.nested).toBe(files.length);

      // Separate pages prevent globals from a native script masking a missing built export.
      const nativePage = await context.newPage();
      const errors = [];
      for (const target of [nativePage, page]) target.on('pageerror', error => errors.push(error.message));
      const expected = await evaluateFiles(nativePage, input, files, cases);
      const actual = await evaluateFiles(page, output, ['sah-runtime.js', ...files], cases);
      expect(errors).toEqual([]);
      for (const [i, [name, , value]] of cases.entries()) {
        // SameValue comparison distinguishes -0, +0, NaN and undefined.
        expect(expected[i], name + ' native case ' + i).toBe(value);
        expect(actual[i], name + ' built case ' + i).toBe(expected[i]);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
