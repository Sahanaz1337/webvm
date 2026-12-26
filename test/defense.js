'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const { compileSource } = require('../src/compiler');
const { pack } = require('../src/packer');
const { resolveConfigObject } = require('../src/config/resolve');
const srv = require('../src/server/attest.js');

const ROOT = path.join(__dirname, '..');
const BLAKE3 = fs.readFileSync(path.join(ROOT, 'src', 'crypto', 'blake3.js'), 'utf8');
const DEFENSE = fs.readFileSync(path.join(ROOT, 'src', 'runtime', 'sah-defense.js'), 'utf8');
const RUNTIME = fs.readFileSync(path.join(ROOT, 'src', 'runtime', 'sah-runtime.js'), 'utf8');
const GUARD = fs.readFileSync(path.join(ROOT, 'src', 'runtime', 'sah-guard.js'), 'utf8');

function makeSandbox(defenseCfg, extra = {}) {
  const sb = {
    console, Math, JSON, Object, Array, String, Number, Boolean, Promise, Reflect, Symbol,
    Uint8Array, TextEncoder, TypeError, ReferenceError, Error, RegExp, Map, Set, Date,
    parseInt, parseFloat, Intl, Proxy,
    navigator: {
      userAgent: 'Mozilla/5.0 Chrome/120', language: 'en-US', languages: ['en-US', 'en'],
      platform: 'Win32', hardwareConcurrency: 8, webdriver: false, plugins: { length: 3 }
    },
    screen: { width: 1920, height: 1080, colorDepth: 24, pixelDepth: 24 },
    innerWidth: 1920, innerHeight: 1080, outerWidth: 1920, outerHeight: 1080,
    performance: { now: () => 1000 },
    crypto: { getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = (i * 37 + 11) & 255; return a; } },
    addEventListener() {},
    setTimeout, clearTimeout
  };
  sb.window = sb;
  sb.globalThis = sb;
  sb.__SAH_DEFENSE_CONFIG__ = defenseCfg;
  Object.assign(sb, extra);
  vm.createContext(sb);
  vm.runInContext(BLAKE3, sb);
  vm.runInContext(DEFENSE, sb);
  vm.runInContext('var __SAH_DEFENSE_CONFIG__ = ' + JSON.stringify(defenseCfg || null) + ';', sb);
  vm.runInContext(RUNTIME, sb);
  vm.runInContext(GUARD, sb);
  return sb;
}

function loadCompiled(sb, src, opts = {}) {
  const r = compileSource(src, opts);
  for (const d of r.definitions) sb.__sah.define(d.id, d);
  vm.runInContext(r.code, sb);
  return r;
}

(async () => {
  let pass = 0, fail = 0;
  const t = async (name, fn) => {
    try { await fn(); console.log('  ok   ' + name); pass++; }
    catch (e) { console.log('  FAIL ' + name + ' -> ' + e.message); fail++; }
  };

  await t('1. code integrity verification detects tampered registry metadata', () => {
    const sb = makeSandbox({
      enabled: true,
      vmSelfDefense: { integrity: { enabled: true, mode: 'decoy', checkInterval: 0 } }
    });
    const src = 'function f(a){ return a + 100; }';
    const r = compileSource(src);
    const d = r.definitions[0];
    for (const def of r.definitions) sb.__sah.define(def.id, def);
    vm.runInContext(r.code, sb);
    assert.strictEqual(sb.f(1), 101, 'normal execution unaffected');
    // Tamper the definition object held by the runtime registry (same reference)
    d.consts = d.consts.map((c) => (typeof c === 'number' ? c + 777 : c));
    const val = sb.__sah.exec(d.id, [1], null);
    assert.notStrictEqual(val, 101, 'tampered bytecode yields decoy, not original');
    assert(sb.__sahDefense.state.hits.vmIntegrity, 'vmIntegrity bit set');
    assert(sb.__sahDefense.state.decoy, 'decoy mode tripped');
  });

  await t('2. function hook detection flags patched native Function.prototype.call', () => {
    const sb = makeSandbox({
      enabled: true,
      vmSelfDefense: { hookDetection: { enabled: true, mode: 'report', checkInterval: 0 } }
    });
    sb.__sahDefense.checkHooks(true);
    assert(!sb.__sahDefense.state.hits.fnHook, 'clean runtime has no hook hit: ' + sb.__sahDefense.state.reason);
    vm.runInContext('(function(){var o=Function.prototype.call;Function.prototype.call=function(){return o.apply(this,arguments);};})();', sb);
    sb.__sahDefense.checkHooks(true);
    assert(sb.__sahDefense.state.hits.fnHook, 'fnHook bit set after hook');
  });

  await t('3. proxy traps return decoy registry and record proxyTrap hit', () => {
    const sb = makeSandbox({
      enabled: true,
      vmSelfDefense: { proxyTraps: { enabled: true, mode: 'report' } }
    });
    const decoy = sb.__sah.registry;
    assert(decoy && decoy.fn_1, 'decoy registry returned');
    assert.strictEqual(decoy.fn_1.name, 'decoy_1');
    assert(sb.__sahDefense.state.hits.proxyTrap, 'proxyTrap hit recorded');
    assert.strictEqual(sb.__sah.unmask(), 'decoy-unmasked-bytecode');
    assert(Object.keys(sb.__sah).includes('__sahVault'), 'decoy key exposed to enumeration');
  });

  await t('4. call stack validation flags CDP/eval frames', () => {
    const sb = makeSandbox({
      enabled: true,
      vmSelfDefense: { stackValidation: { enabled: true, mode: 'report', checkInterval: 0 } }
    });
    sb.__sahDefense.checkStack(true);
    assert(!sb.__sahDefense.state.hits.stackFrame, 'normal stack clean');
    vm.runInContext('__sahDefense.checkStack(true);', sb, { filename: 'Runtime.evaluate' });
    assert(sb.__sahDefense.state.hits.stackFrame, 'CDP eval frame detected');
  });

  await t('5. workflow disruption returns plausible wrong results consistently', () => {
    const sb = makeSandbox({
      enabled: true,
      vmSelfDefense: {
        integrity: { enabled: true, mode: 'decoy', checkInterval: 0 },
        workflowDisruption: { enabled: true, mode: 'decoy', decoyCycles: 3 }
      }
    });
    const r = loadCompiled(sb, 'function calc(a){ return a * 37 + 100; }');
    const id = r.definitions[0].id;
    const good = sb.__sah.exec(id, [2], null);
    assert.strictEqual(good, 174);
    sb.__sahDefense.trip('antiLLM', 'decoy');
    const d1 = sb.__sah.exec(id, [2], null);
    const d2 = sb.__sah.exec(id, [2], null);
    assert.notStrictEqual(d1, 174, 'decoy value differs from real');
    assert.strictEqual(d1, d2, 'decoy value stable within session');
  });

  await t('6. DevTools size-delta detection & response', () => {
    const sb = makeSandbox({
      enabled: true,
      virtualDebug: { devtools: { enabled: true, response: 'decoy', checkInterval: 0, sizeDelta: 200 } }
    });
    sb.outerWidth = 1920; sb.innerWidth = 1400; // 520px dock
    const open = sb.__sahDefense.devtoolsOpen();
    assert.strictEqual(open, true, 'devtools detected');
    assert(sb.__sahDefense.state.hits.devtoolsActive);
    assert(sb.__sahDefense.state.decoy, 'decoy response applied');
  });

  await t('7. breakpoint neutralization via timing probes', () => {
    const sb = makeSandbox({
      enabled: true,
      virtualDebug: { breakpointNeutralization: { enabled: true, thresholdMs: 120, toStringThresholdMs: 10, maxExecMs: 2000, response: 'report' } }
    });
    let t = 1000;
    sb.performance.now = () => (t += 200);
    sb.__sahDefense.breakpointProbe(true);
    assert(sb.__sahDefense.state.hits.debuggerTiming, 'debugger stall detected');
    const sb2 = makeSandbox({
      enabled: true,
      virtualDebug: { breakpointNeutralization: { enabled: true, response: 'report', maxExecMs: 1 } }
    });
    loadCompiled(sb2, 'function f(){ return 1; }');
    sb2.__sahDefense.afterExec(0);
    assert(sb2.__sahDefense.state.hits.debuggerTiming, 'long exec stall detected');
  });

  await t('8. environment fingerprint & server-side header binding', () => {
    const sb = makeSandbox({ enabled: true });
    const fp = sb.__sahDefense.fingerprint();
    assert(/^[0-9a-f]{16,}$/.test(fp), 'fingerprint is hex digest: ' + fp);
    assert.strictEqual(fp, sb.__sahDefense.fingerprint(), 'fingerprint stable');
    const cfg = resolveConfigObject({ defense: { virtualDebug: { antiLLM: { requireRuntimeProof: false } } } });
    const g = srv.createGuardFromConfig(cfg, { powDifficulty: 8 });
    const hdr = sb.__sahGuard.createClient(sb, {
      enabledMap: { webdriver: false, cdp: false }, weights: {}, requireRuntimeProof: false
    }).buildAttestHeader();
    const ok = g.handle({ method: 'GET', path: '/api', headers: { 'X-SA-Attest': hdr, 'X-SA-Fp': fp } });
    assert.strictEqual(ok.status, 200);
    const bad = g.handle({ method: 'GET', path: '/api', headers: { 'X-SA-Attest': hdr, 'X-SA-Fp': 'deadbeefdeadbeef' } });
    assert.strictEqual(bad.status, 403);
    assert.strictEqual(bad.body.error, 'fingerprint_mismatch');
  });

  await t('9. decoy bytecode region emitted & normal execution stays exact', () => {
    const sb = makeSandbox({ enabled: true });
    const r = loadCompiled(sb, 'function secret(x){ return x * 13 - 5; }', {
      handlerDecoys: 8, decoyBytecode: 8, opcodeRandomization: true
    });
    const m = r.definitions[0];
    assert(m.decoy && m.decoy.offset > 0, 'decoy region metadata present');
    assert(m.consts.some((c) => typeof c === 'string' && c.indexOf('__sah_decoy_key_') === 0), 'fake key constants embedded');
    assert.strictEqual(sb.secret(3), 34, 'real code still exact');
  });

  await t('10. client telemetry is distinct from one-use server authorization', () => {
    const sb = makeSandbox({ enabled: true });
    const cfg = resolveConfigObject({});
    const g = srv.createGuardFromConfig(cfg, { powDifficulty: 8 });
    const client = sb.__sahGuard.createClient(sb, {
      enabledMap: { webdriver: false, cdp: false, stealthOverride: false, debuggerTiming: false },
      weights: {}, headerName: 'X-SA-Attest', fingerprintHeader: 'X-SA-Fp', requireRuntimeProof: true
    });
    const live = client.buildAttestHeader();
    const parsed = srv.decodeAttestFull(live);
    assert(parsed.r && parsed.r.length >= 16, 'runtime signal generated: ' + parsed.r);
    assert(parsed.fph === sb.__sahDefense.fingerprint(), 'fingerprint bound into attest');

    const request = { method: 'GET', path: '/api', scope: 'test-account' };
    const headers = { 'X-SA-Attest': live, 'X-SA-Fp': parsed.fph };
    assert.strictEqual(g.handle({ ...request, headers }).status, 403);
    const ticket = g.issueRuntimeTicket({ ...request, attestHeader: live });
    const ok = g.handle({ ...request, headers: { ...headers, 'X-SA-Ticket': ticket } });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok));

    // The compatibility check only validates the signal format and time.
    const signals = srv.createGuardFromConfig(cfg, { requireRuntimeProof: false, requireRuntimeSignal: true });
    const staticOnly = srv.decodeAttestFull(live);
    delete staticOnly.r;
    const fake = Buffer.from(JSON.stringify(staticOnly)).toString('base64url');
    const denied = signals.handle({ method: 'GET', path: '/api', headers: { 'X-SA-Attest': fake, 'X-SA-Fp': parsed.fph } });
    assert.strictEqual(denied.status, 403);
    assert.strictEqual(denied.body.error, 'runtime_proof_required');

    // Stale timestamp rejected
    const stale = Object.assign({}, srv.decodeAttestFull(live), { t: Date.now() - 3600000 });
    const staleHdr = Buffer.from(JSON.stringify(stale)).toString('base64url');
    assert.strictEqual(signals.handle({ method: 'GET', path: '/api', headers: { 'X-SA-Attest': staleHdr, 'X-SA-Fp': parsed.fph } }).status, 403);
  });

  await t('11. packed bundle wires defense config, runtime, guard and manifest', () => {
    const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm-def-'));
    const input = path.join(dir, 'dist'), output = path.join(dir, 'out');
    fs.mkdirSync(input);
    fs.writeFileSync(path.join(input, 'index.html'), '<html><head></head><body><script src="app.js"></script></body></html>');
    fs.writeFileSync(path.join(input, 'app.js'), 'function f(a){ return a + 1; } globalThis.out = f(41);');
    pack({ input, output, config: { strength: 'standard', detectors: { items: { cdp: { weight: 55 } } } } });
    const rt = fs.readFileSync(path.join(output, 'sah-runtime.js'), 'utf8');
    const guardJs = fs.readFileSync(path.join(output, 'sah-guard.js'), 'utf8');
    assert(rt.includes('__sahDefense'), 'defense runtime bundled');
    assert(rt.includes('__sah_decoy_key_'), 'decoy constants bundled');
    assert(rt.includes('__SAH_DEFENSE_CONFIG__') && rt.includes('"vmSelfDefense"'), 'defense config embedded');
    assert(guardJs.includes('"cdp":55'), 'custom detector weight embedded');
    assert(guardJs.includes('X-SA-Fp') && guardJs.includes('__SAH_GUARD__.attach'), 'guard auto-init fixed');
    assert(fs.existsSync(path.join(output, 'sah-manifest.json')));

    // Execute bundle end-to-end
    const html = fs.readFileSync(path.join(output, 'index.html'), 'utf8');
    const sb = makeSandbox(null);
    const re = /<script([^>]*)>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(html))) {
      const sm = m[1].match(/src=["']([^"']+)["']/);
      vm.runInContext(sm ? fs.readFileSync(path.join(output, sm[1]), 'utf8') : m[2], sb);
    }
    assert.strictEqual(sb.out, 42, 'packed JS still executes correctly');
  });

  await t('12. workflowDisruption mode=disrupt drifts outputs and poisons inspection surface', () => {
    const sb = makeSandbox({
      enabled: true,
      response: 'decoy',
      vmSelfDefense: {
        proxyTraps: { enabled: true, mode: 'decoy' },
        workflowDisruption: { enabled: true, mode: 'disrupt', decoyCycles: 3 }
      }
    });
    const r = loadCompiled(sb, 'function secretCalc(a){ return a * 19 + 42; }', {
      handlerDecoys: 8, decoyBytecode: 8, handlerVariants: 4, nestedVM: false
    });
    const id = r.definitions[0].id;
    assert.strictEqual(sb.__sah.exec(id, [3], null), 99, 'normal call stays exact');
    sb.__sahDefense.trip('antiLLM');
    const snap = sb.__sahDefense.snapshot();
    assert.strictEqual(snap.decoy, true);
    assert.strictEqual(snap.disrupted, true);
    assert.strictEqual(snap.workflowDisruption.mode, 'disrupt');
    const v1 = sb.__sah.exec(id, [3], null);
    const v2 = sb.__sah.exec(id, [3], null);
    const v3 = sb.__sah.exec(id, [3], null);
    assert.notStrictEqual(v1, 99);
    assert.notStrictEqual(v1, v2, 'disrupt mode drifts across calls');
    assert.notStrictEqual(v2, v3, 'disrupt mode continues drifting');
    const reg1 = sb.__sah.registry;
    const reg2 = sb.__sah.registry;
    assert.notStrictEqual(reg1.fn_1.consts[0], reg2.fn_1.consts[0], 'decoy registry mutates on repeated inspection');
    assert.notStrictEqual(sb.__sah.unmask(), sb.__sah.unmask(), 'unmask output rotates under disruption');
    assert(Object.keys(sb.__sah).some((k) => k.indexOf('__sahEpoch_') === 0), 'dynamic epoch canary key injected');
    const stats = sb.__sah.executionStats();
    assert(stats.decoyExecutions >= 3 && stats.decoySteps > 0, 'decoy bytecode region executed during disruption');
    const hdr = sb.__sahGuard.createClient(sb, {
      enabledMap: { webdriver: false, cdp: false }, weights: {}, requireRuntimeProof: false
    }).buildAttestHeader();
    const decoded = srv.decodeAttestFull(hdr);
    assert.strictEqual(decoded.d, 1, 'disrupted state sets decoy flag in attest');
    assert.strictEqual(decoded.b.antiLLM, 1, 'antiLLM detector bit set');
  });

  await t('13. workflowDisruption mode=deny, mode=report and enabled=false honor configured policy', () => {
    const sbDeny = makeSandbox({
      enabled: true,
      response: 'decoy',
      vmSelfDefense: { workflowDisruption: { enabled: true, mode: 'deny', decoyCycles: 2 } }
    });
    loadCompiled(sbDeny, 'function fnA(x){ return x + 1; }');
    assert.throws(() => sbDeny.__sahDefense.trip('vmIntegrity', 'decoy'), /SAH: protected runtime/);
    assert.strictEqual(sbDeny.__sahDefense.snapshot().denied, true);
    assert.throws(() => sbDeny.fnA(5), /SAH: protected runtime/);

    const sbReport = makeSandbox({
      enabled: true,
      response: 'perCheck',
      vmSelfDefense: { workflowDisruption: { enabled: true, mode: 'report', decoyCycles: 2 } }
    });
    loadCompiled(sbReport, 'function fnB(x){ return x + 2; }');
    sbReport.__sahDefense.trip('workflowDisruption', 'decoy');
    assert.strictEqual(sbReport.__sahDefense.snapshot().decoy, false);
    assert.strictEqual(sbReport.fnB(5), 7, 'workflowDisruption mode=report preserves result');

    const sbOff = makeSandbox({
      enabled: true,
      response: 'decoy',
      vmSelfDefense: { workflowDisruption: { enabled: false, mode: 'disrupt', decoyCycles: 4 } }
    });
    const rOff = loadCompiled(sbOff, 'function fnC(x){ return x + 10; }');
    sbOff.__sahDefense.trip('antiLLM', 'decoy');
    assert.strictEqual(sbOff.__sahDefense.snapshot().disrupted, false, 'disabled workflowDisruption does not enter disrupt mode');
    const a = sbOff.__sah.exec(rOff.definitions[0].id, [1], null);
    const b = sbOff.__sah.exec(rOff.definitions[0].id, [1], null);
    assert.notStrictEqual(a, 11);
    assert.strictEqual(a, b, 'disabled workflowDisruption stays session-stable decoy');
  });

  await t('14. nested and single functions both execute decoy bytecode and tolerate BigInt/cyclic args', () => {
    const sb = makeSandbox({
      enabled: true,
      response: 'decoy',
      vmSelfDefense: { workflowDisruption: { enabled: true, mode: 'decoy', decoyCycles: 2 } }
    });
    const r = loadCompiled(sb, 'function nestedCalc(a){ return a + 7; }', {
      nestedVM: true, handlerDecoys: 6, decoyBytecode: 6, handlerVariants: 4
    });
    const def = r.definitions[0];
    assert(def.nested, 'compiled as nested function');
    assert(def.decoy && def.decoy.offset === 2, 'nested function preserves decoy bytecode region');
    sb.__sahDefense.trip('antiLLM', 'decoy');
    const cyclic = {};
    cyclic.self = cyclic;
    const out1 = sb.__sah.exec(def.id, [42n, cyclic], null);
    const out2 = sb.__sah.exec(def.id, [42n, cyclic], null);
    assert.strictEqual(out1, out2, 'decoy handles BigInt and cyclic arguments cleanly');
    const stats = sb.__sah.executionStats();
    assert.strictEqual(stats.decoyExecutions, 2);
    assert(stats.decoySteps > 0, 'nested function ran decoy bytecode steps: ' + stats.decoySteps);
  });

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
