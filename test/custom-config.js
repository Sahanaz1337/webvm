'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const { pack } = require('../src/packer');
const { resolveConfigObject } = require('../src/config/resolve');
const srv = require('../src/server/attest.js');

function makeProject(appSrc) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm-cfg-'));
  const input = path.join(rootDir, 'dist');
  const output = path.join(rootDir, 'out');
  fs.mkdirSync(input, { recursive: true });
  fs.writeFileSync(path.join(input, 'index.html'),
    '<html><head></head><body><script src="app.js"></script></body></html>');
  fs.writeFileSync(path.join(input, 'app.js'), appSrc);
  return { input, output };
}

function runBundle(dir) {
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  const sb = { console, Math, JSON, Object, Array, String, Number, Boolean, Promise, Reflect, TextEncoder, Uint8Array,
    TypeError, ReferenceError, Error, RegExp, Map, Set, Date, parseInt, parseFloat, window: {} };
  sb.window = sb;
  sb.globalThis = sb;
  vm.createContext(sb);
  // collect inline scripts first, then external scripts in HTML order
  const re = /<script([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    const attrs = m[1];
    const srcM = attrs.match(/src=["']([^"']+)["']/);
    if (srcM) {
      vm.runInContext(fs.readFileSync(path.join(dir, srcM[1]), 'utf8'), sb);
    } else if (m[2].trim()) {
      vm.runInContext(m[2], sb);
    }
  }
  return sb;
}

(async () => {
  let pass = 0, fail = 0;
  const t = async (name, fn) => {
    try { await fn(); console.log('  ok   ' + name); pass++; }
    catch (e) { console.log('  FAIL ' + name + ' -> ' + e.message); fail++; }
  };

  await t('strength=off disables everything -> clean JS, zero injected scripts', () => {
    const { input, output } = makeProject('function f(a){ return a * 2; } globalThis.out = f(21);');
    pack({ input, output, config: { strength: 'off' } });
    const html = fs.readFileSync(path.join(output, 'index.html'), 'utf8');
    assert(!html.includes('sah-runtime.js') && !html.includes('sah-guard.js'), 'no packer scripts injected');
    assert(!fs.existsSync(path.join(output, 'sah-runtime.js')));
    assert(!fs.existsSync(path.join(output, 'sah-guard.js')));
    assert(!fs.existsSync(path.join(output, 'sah-manifest.json')));
    const app = fs.readFileSync(path.join(output, 'app.js'), 'utf8');
    assert(!app.includes('__sah.exec'));
    assert.strictEqual(runBundle(output).out, 42);
  });

  await t('vm.enabled=false but AST custom (CFF + deadCode + stringArray + base54) works without runtime', () => {
    const src = 'function calc(v){ var a = v + 1; var b = a * 2; var c = "my secret token"; var d = b - 1; return d; } globalThis.out = [calc(5), calc(0)];';
    const { input, output } = makeProject(src);
    const cfg = resolveConfigObject({
      vm: { enabled: false },
      detectors: { mode: 'off' },
      shell: { integrity: { enabled: false } },
      ast: {
        stringArray: { enabled: true, encoding: 'base64', threshold: 3 },
        controlFlowFlattening: { enabled: true, threshold: 1 },
        deadCode: { enabled: true, rate: 1 },
        identifierRenaming: { enabled: true, generator: 'base54' }
      }
    });
    pack({ input, output, config: cfg });
    assert(!fs.existsSync(path.join(output, 'sah-runtime.js')), 'no VM runtime when VM disabled');
    assert(!fs.existsSync(path.join(output, 'sah-guard.js')), 'no guard when detectors off');
    assert(!fs.existsSync(path.join(output, 'sah-manifest.json')), 'manifest disabled');
    const app = fs.readFileSync(path.join(output, 'app.js'), 'utf8');
    assert(/switch\s*\(/.test(app), 'CFF emitted switch');
    assert(app.includes('typeof Math'), 'dead code predicate present');
    assert(!app.includes('my secret token'), 'string encoded');
    const sb = runBundle(output);
    assert.deepStrictEqual(Array.from(sb.out), [11, 1]);
  });

  await t('include/exclude selection is exact', () => {
    const src = 'function alpha(x){ return x + 1; } function beta(x){ return x + 2; } function gamma(x){ return x + 3; } globalThis.out = alpha(1) + beta(1) + gamma(1);';
    const { input, output } = makeProject(src);
    pack({ input, output, config: {
      vm: { enabled: true, include: ['alpha'], exclude: ['gamma'], coverage: 0.1, scoreThreshold: 90 },
      detectors: { mode: 'off' }, ast: { stringArray: { enabled: false }, identifierRenaming: { enabled: false }, controlFlowFlattening: { enabled: false }, deadCode: { enabled: false } }
    } });
    const app = fs.readFileSync(path.join(output, 'app.js'), 'utf8');
    const extract = (name) => {
      const i = app.indexOf('function ' + name + '(');
      const next = app.indexOf('function ', i + 10);
      return app.slice(i, next === -1 ? app.length : next);
    };
    assert(extract('alpha').includes('__sah.exec'), 'alpha forced via include');
    assert(!extract('gamma').includes('__sah.exec'), 'gamma excluded');
    assert.strictEqual(runBundle(output).out, 2 + 3 + 4);
  });

  await t('opcodeRandomization=false and handlerDecoys=false honored in bundle', () => {
    const { input, output } = makeProject('function f(a){ return a + 5; } globalThis.out = f(1);');
    pack({ input, output, config: { vm: { enabled: true, isa: { opcodeRandomization: false, handlerDecoys: false } }, detectors: { mode: 'off' } } });
    const rt = fs.readFileSync(path.join(output, 'sah-runtime.js'), 'utf8');
    assert(!rt.includes('"perm":'), 'no perm table emitted when randomization off');
    assert.strictEqual(runBundle(output).out, 6);
  });

  await t('inline loader stub embeds runtime directly in HTML', () => {
    const { input, output } = makeProject('function f(a){ return a + 9; } globalThis.out = f(1);');
    pack({ input, output, config: { vm: { enabled: true }, shell: { loaderStub: { inline: true } }, detectors: { mode: 'off' } } });
    const html = fs.readFileSync(path.join(output, 'index.html'), 'utf8');
    assert(!html.includes('src="sah-runtime.js"'));
    assert(html.includes('function')) && assert(html.length > 5000);
    assert.strictEqual(runBundle(output).out, 10);
  });

  await t('per-detector enabled/weights & custom attest header/cookie respected end to end', () => {
    const cfg = resolveConfigObject({
      detectors: { items: { webdriver: { enabled: false, weight: 30, tier: 'low' } } },
      protocol: {
        attest: { header: 'X-My-Attest' },
        token: { cookie: { name: 'my_sess' }, ttlSeconds: 120 }
      }
    });
    const { input, output } = makeProject('globalThis.ok = 1;');
    pack({ input, output, config: cfg });
    const guardJs = fs.readFileSync(path.join(output, 'sah-guard.js'), 'utf8');
    assert(guardJs.includes('"webdriver":false'), 'disabled detector passed to bundle');
    assert(guardJs.includes('X-My-Attest'), 'custom header embedded');

    // run guard bundle in browser-like window with fetch stub to confirm header name used
    const w = {
      navigator: { webdriver: true, userAgent: 'Mozilla/5.0 Chrome', plugins: { length: 3 }, languages: ['en'] },
      innerWidth: 800, outerWidth: 800, addEventListener() {}, Promise
    };
    w.window = w;
    w.fetch = function () { return Promise.resolve({}); };
    Object.assign(w, { console, Math, JSON, Object, Array, String, Number, Boolean, Promise, TypeError, Error });
    w.globalThis = w;
    vm.createContext(w);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'runtime', 'sah-defense.js'), 'utf8'), w);
    vm.runInContext(guardJs, w);
    // trigger wrapped fetch -> sets X-My-Attest
    let captured = null;
    w.fetch = (input, init) => { captured = init && init.headers; return Promise.resolve({}); };
    // attach wraps original w.fetch captured at init time; call client directly to verify headerName too
    const hdr = w.__SAH_GUARD__.buildAttestHeader();
    const g = srv.createGuardFromConfig(cfg, { powDifficulty: 8 });
    assert(guardJs.includes('X-SA-Fp'), 'fingerprint header embedded');
    const request = { method: 'GET', path: '/api', scope: 'test-account' };
    const ticket = g.issueRuntimeTicket({ ...request, attestHeader: hdr });
    const res = g.handle({ ...request, headers: {
      'X-My-Attest': hdr, 'X-SA-Fp': w.__sahDefense.fingerprint(), 'X-SA-Ticket': ticket
    } });
    assert.strictEqual(res.status, 200, JSON.stringify(res));
    assert(res.headers['set-cookie'].startsWith('my_sess='), res.headers['set-cookie']);
    const cookiePair = res.headers['set-cookie'].split(';')[0];
    const again = g.handle({ ...request, headers: { cookie: cookiePair } });
    assert.strictEqual(again.status, 200);
    void captured;
  });

  await t('explicit overrides beat strength preset', () => {
    const { input, output } = makeProject('function f(a){ return a * 3; } globalThis.out = f(2);');
    pack({ input, output, config: { strength: 'off', overrides: { 'vm.enabled': true }, detectors: { mode: 'off' } } });
    const app = fs.readFileSync(path.join(output, 'app.js'), 'utf8');
    assert(app.includes('__sah.exec'));
    assert.strictEqual(runBundle(output).out, 6);
  });

  await t('strength=basic filters by coverage/score via preset', () => {
    // 10 functions with tiny scores (below basic threshold 30)
    const fns = Array.from({ length: 10 }, (_, i) => `function f${i}(a){ return a + ${i}; }`).join('\n');
    const { input, output } = makeProject(fns + '\nglobalThis.out = f0(1)+f9(1);');
    pack({ input, output, config: { strength: 'basic', detectors: { mode: 'off' }, ast: { stringArray: { enabled: false }, identifierRenaming: { enabled: false } } } });
    const app = fs.readFileSync(path.join(output, 'app.js'), 'utf8');
    const vmCount = (app.match(/__sah\.exec/g) || []).length;
    assert(vmCount < 10, 'basic preset should virtualize fewer than 10 tiny functions (got ' + vmCount + ')');
    assert.strictEqual(runBundle(output).out, 11);
  });

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
