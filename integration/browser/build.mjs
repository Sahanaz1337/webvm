import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { preview } from 'vite';
import { bundles, frameworks, makeSites, strengths } from '../matrix.mjs';
import { pack } from '../../src/packer/index.js';
import fixtures from '../../test/language-fixtures.js';

// Serve each default profile with its normal generated HTML and scripts.
function makeOrderSites(root) {
  const input = path.join(root, 'dist', 'orders', 'native');
  mkdirSync(input, { recursive: true });
  writeFileSync(path.join(input, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"></head><body><script src="./orders.js"></script><script src="./subtotal.js"></script></body></html>');
  // Keep the lexical-scope example in its own file, as in the Node regression.
  const subtotal = fixtures.find(f => f.name === 'direct-eval');
  writeFileSync(path.join(input, 'subtotal.js'), 'globalThis.readSubtotal = ' + subtotal.source + ';\n');
  writeFileSync(path.join(input, 'orders.js'), [
    'globalThis.divide = function divide(a,b){return a/b};',
    'globalThis.bill = function bill({price},qty,fee=1){return price*qty+fee};',
    'globalThis.discounts = function discounts(prices){',
    '  const reads=[];',
    '  for(let i=0;i<prices.length;i++)reads.push(()=>prices[i]-i);',
    '  return reads.map(read=>read());',
    '};',
    'globalThis.quotes = async function* quotes(p){const value=await p;yield value+2;return value};',
    'globalThis.tax = function tax(){return ()=>this.rate};',
    'globalThis.owner = function owner(){"use strict";return this===undefined};',
    'globalThis.total = (a,...items)=>a+items.length;'
  ].join('\n'));
  for (const strength of strengths) {
    pack({ input, output: path.join(root, 'dist', 'orders', strength), config: { strength }, strict: true });
  }
}

// Only the generated fixtures exist on the ephemeral CI runner's preview server.
export default async function setup() {
  const root = mkdtempSync(path.join(tmpdir(), 'webvm-browser-'));
  const remove = () => rmSync(root, { recursive: true, force: true });
  try {
    for (const bundler of Object.keys(bundles)) {
      for (const framework of frameworks) {
        await makeSites(bundler, framework, path.join(root, 'dist', bundler, framework));
      }
    }
    makeOrderSites(root);
    const server = await preview({
      root, appType: 'mpa', configFile: false, publicDir: false, logLevel: 'silent',
      preview: { host: '127.0.0.1', port: 0, open: false }
    });
    process.env.WEBVM_TEST_ORIGIN = 'http://127.0.0.1:' + server.httpServer.address().port;
    return async () => {
      try { await server.close(); } finally { remove(); }
    };
  } catch (error) {
    remove();
    throw error;
  }
}
