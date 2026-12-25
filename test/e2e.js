'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const { pack } = require('../src/packer');
const guard = require('../src/runtime/sah-guard.js');
const srv = require('../src/server/attest.js');

function runPacked(inputDir, outputDir, config) {
  const summary = pack({ input: inputDir, output: outputDir, config });
  return summary;
}

(async () => {
  let pass = 0, fail = 0;
  const t = async (name, fn) => {
    try { await fn(); console.log('  ok   ' + name); pass++; }
    catch (e) { console.log('  FAIL ' + name + ' -> ' + e.stack); fail++; }
  };

  const baseCfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'root', 'sahanaz1337', 'sah.config.full.json'), 'utf8'));

  await t('pack dist → HTML inject + runtime + virtualized functions run', () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm-pack-'));
    const input = path.join(rootDir, 'dist');
    const output = path.join(rootDir, 'dist-protected');
    fs.mkdirSync(path.join(input, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(input, 'index.html'),
      '<!doctype html><html><head><title>t</title></head><body><script src="app.js"></script></body></html>');
    fs.writeFileSync(path.join(input, 'assets', 'style.css'), 'body{color:#000}');
    const appSrc = `
      function add(a, b) { return a + b; }
      async function fetchVal(x) { const v = await Promise.resolve(x * 3); return v + 1; }
      window.results = [add(2, 3), fetchVal(10)];
    `;
    fs.writeFileSync(path.join(input, 'app.js'), appSrc);

    const summary = runPacked(input, output, baseCfg);
    assert.strictEqual(summary.virtualized, 2);
    assert(fs.existsSync(path.join(output, 'sah-runtime.js')));
    assert(fs.existsSync(path.join(output, 'sah-guard.js')));
    assert(fs.existsSync(path.join(output, 'sah-manifest.json')));
    assert(fs.existsSync(path.join(output, 'assets', 'style.css')));
    const html = fs.readFileSync(path.join(output, 'index.html'), 'utf8');
    assert(html.includes('src="sah-runtime.js"'));
    assert(html.includes('src="sah-guard.js"'));
    assert(html.indexOf('sah-runtime.js') < html.indexOf('app.js'), 'runtime must load before app.js');
    const packedJs = fs.readFileSync(path.join(output, 'app.js'), 'utf8');
    assert(packedJs.includes('__sah.exec'));

    // Execute packed output in a browser-like context (as if browser loaded runtime then app.js)
    const win = { navigator: { userAgent: 'Mozilla/5.0 Chrome', plugins: [1, 2] } };
    const sandbox = {
      console, Math, JSON, Object, Array, String, Number, Boolean, Promise, Reflect,
      TypeError, ReferenceError, Error, window: win, navigator: win.navigator, Date
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(output, 'sah-runtime.js'), 'utf8'), sandbox);
    vm.runInContext(packedJs, sandbox);
    return Promise.all([win.results[0], win.results[1]]).then(([a, b]) => {
      assert.strictEqual(a, 5);
      assert.strictEqual(b, 31);
    });
  });

  await t('nested html gets relative runtime path', () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm-rel-'));
    const input = path.join(rootDir, 'dist');
    const output = path.join(rootDir, 'out');
    fs.mkdirSync(path.join(input, 'pages'), { recursive: true });
    fs.writeFileSync(path.join(input, 'pages', 'a.html'), '<html><body>x</body></html>');
    pack({ input, output, config: baseCfg });
    const html = fs.readFileSync(path.join(output, 'pages', 'a.html'), 'utf8');
    assert(html.includes('src="../sah-runtime.js"'));
  });

  await t('guard detectors + scoring on headless-like window', () => {
    const w = { navigator: { webdriver: true, userAgent: 'Mozilla/5.0 HeadlessChrome/120', plugins: { length: 0 } }, innerWidth: 800, outerWidth: 800 };
    const res = guard.runDetectors(w, { devtools: true }, guard.DEFAULT_WEIGHTS);
    assert.strictEqual(res.bits.webdriver, 1);
    assert.strictEqual(res.bits.headlessUA, 1);
    assert.strictEqual(res.bits.plugins, 1);
    const client = guard.createClient(w, {});
    const h = client.buildAttestHeader();
    const bits = srv.decodeAttest(h);
    assert(bits && bits.webdriver === 1);
  });

  await t('protocol: token sign/verify, tamper rejection, zero extra requests with cookie', () => {
    const keys = srv.generateKeys();
    const g = srv.createGuard({ keys, powDifficulty: 10, risk: { low: 20, medium: 40, high: 60, critical: 90 } });
    const r1 = g.handle({ method: 'GET', path: '/api/me', headers: {} });
    assert.strictEqual(r1.status, 200);
    assert.strictEqual(r1.decision, 'anonymous');

    // first business request carries X-SA-Attest once → Set-Cookie token
    const cleanWin = { navigator: { webdriver: false, userAgent: 'Mozilla/5.0 Chrome', plugins: { length: 3 }, languages: ['en-US'] }, outerWidth: 1200, innerWidth: 1000 };
    const client = guard.createClient(cleanWin, {});
    const r2 = g.handle({ method: 'GET', path: '/api/me', headers: { 'X-SA-Attest': client.buildAttestHeader() } });
    assert.strictEqual(r2.status, 200);
    assert.strictEqual(r2.decision, 'issued');
    assert(r2.headers['set-cookie'].includes('__sa_t='));
    const cookie = r2.headers['set-cookie'].split(';')[0];

    // subsequent requests carry only cookie → 0 extra attest requests
    for (let i = 0; i < 5; i++) {
      const r = g.handle({ method: 'GET', path: '/api/me', headers: { cookie } });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.decision, 'allow');
    }

    // tampered token rejected (signature failure) → falls back, no crash
    const badTok = cookie.slice(0, -4) + 'AAAA';
    const r3 = g.handle({ method: 'GET', path: '/api/me', headers: { cookie: '__sa_t=' + badTok.split('=').slice(1).join('=') } });
    assert.notStrictEqual(r3.decision, 'allow');

    // forged client score ignored: send fake high-risk bits → server scores independently
    const botWin = { navigator: { webdriver: true, userAgent: 'HeadlessChrome', plugins: { length: 0 } }, outerWidth: 800, innerWidth: 800 };
    const botClient = guard.createClient(botWin, {});
    const r4 = g.handle({ method: 'GET', path: '/api/me', headers: { 'X-SA-Attest': botClient.buildAttestHeader() } });
    assert.strictEqual(r4.status, 428, 'expected PoW challenge for suspicious client');
    assert(r4.headers['x-sa-challenge']);

    // solve PoW and retry same request → allowed
    const ch = r4.headers['x-sa-challenge'];
    const sol = srv.solvePow(ch, Number(ch.split('.')[3]));
    const r5 = g.handle({ method: 'GET', path: '/api/me', headers: { 'x-sa-challenge': ch, 'x-sa-pow': sol } });
    assert.strictEqual(r5.status, 200);
    assert.strictEqual(r5.decision, 'pow-ok');
  });

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
