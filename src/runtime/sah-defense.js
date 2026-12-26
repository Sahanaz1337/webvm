/* Sahanaz WebVM layered anti-LLM / anti-CDP self-defense runtime.
 * Browser and Node. Heuristics can match legitimate scripts and user actions.
 * In particular a caller filename can appear in an error stack.
 */
(function (root) {
  'use strict';

  var G = (typeof globalThis !== 'undefined') ? globalThis : root;
  var b3 = (typeof root !== 'undefined' && root.blake3js) ? root.blake3js : null;

  function utf8(s) {
    var out = [], i, c, cp;
    s = String(s);
    for (i = 0; i < s.length; i++) {
      c = s.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        var lo = s.charCodeAt(i + 1);
        if (lo >= 0xdc00 && lo <= 0xdfff) { cp = 0x10000 + ((c - 0xd800) << 10) + (lo - 0xdc00); i++; }
        else cp = c;
      } else cp = c;
      if (cp < 0x80) out.push(cp);
      else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
      else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    }
    return new Uint8Array(out);
  }

  function toHex(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    return s;
  }

  function hash(str) {
    try {
      if (b3 && b3.hashBytes) return toHex(b3.hashBytes(utf8(str))).slice(0, 24);
    } catch (e) { /* fallback */ }
    var h = 0x811c9dc5, h2 = 0x9e3779b9, s = String(str);
    for (var i = 0; i < s.length; i++) {
      h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) | 0;
      h2 = Math.imul(h2 + s.charCodeAt(i) + (h2 << 6) + (h2 >>> 2), 0x85ebca6b) | 0;
    }
    // Preserve both unsigned 32-bit fields, including their leading zeroes.
    return (h >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  }

  function now() {
    return (typeof performance !== 'undefined' && performance && performance.now)
      ? performance.now() : Date.now();
  }

  function nativeStr(fn) {
    try { return Function.prototype.toString.call(fn); } catch (e) { return ''; }
  }

  function looksNative(fn) {
    return typeof fn === 'function' && nativeStr(fn).indexOf('[native code]') !== -1;
  }

  var DEFAULTS = {
    enabled: true,
    response: 'perCheck',
    vmSelfDefense: {
      integrity: { enabled: true, mode: 'decoy', checkInterval: 250 },
      hookDetection: { enabled: true, mode: 'report', checkInterval: 1000 },
      proxyTraps: { enabled: true, mode: 'decoy' },
      stackValidation: { enabled: true, mode: 'report', checkInterval: 500 },
      workflowDisruption: { enabled: true, mode: 'decoy', decoyCycles: 2 }
    },
    virtualDebug: {
      devtools: { enabled: true, response: 'report', checkInterval: 500, sizeDelta: 200 },
      breakpointNeutralization: { enabled: true, thresholdMs: 120, toStringThresholdMs: 10, maxExecMs: 2000, response: 'report' },
      fingerprint: { enabled: true, headerName: 'X-SA-Fp' },
      decoyBytecode: { enabled: true, decoyCount: 16 },
      antiLLM: { enabled: true, requireRuntimeProof: true, maxAttestAgeMs: 90000 }
    }
  };

  function merge(a, b) {
    var out = {};
    var k;
    for (k in a) out[k] = a[k];
    for (k in (b || {})) {
      if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && out[k] && typeof out[k] === 'object') {
        out[k] = merge(out[k], b[k]);
      } else out[k] = b[k];
    }
    return out;
  }

  var bootRand = '';
  try {
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      var rb = new Uint8Array(8);
      crypto.getRandomValues(rb);
      bootRand = toHex(rb);
    }
  } catch (e) { /* ignore */ }
  if (!bootRand) bootRand = Math.random().toString(36).slice(2) + Date.now().toString(36);

  var state = {
    hits: Object.create(null),
    decoy: false,
    reason: '',
    bootAt: Date.now(),
    bootRand: bootRand,
    checks: 0,
    lastIntegrity: 0,
    lastHook: 0,
    lastStack: 0,
    lastDevtools: 0,
    lastBreakpoint: 0,
    hookSourceDigests: Object.create(null),
    integritySigs: Object.create(null),
    integrityBroke: false,
    initSourceDigests: Object.create(null)
  };

  var conf = merge(DEFAULTS, {});
  var sahRef = null;
  var guardRef = null;
  var proxyInstalled = false;
  var selfFingerprint = null;

  function opt(path) {
    var cur = conf;
    var parts = path.split('.');
    for (var i = 0; i < parts.length; i++) {
      if (!cur || cur[parts[i]] === undefined) return undefined;
      cur = cur[parts[i]];
    }
    return cur;
  }

  /** Reporting modes leave application return values and exceptions alone. */
  function trip(name, mode, detail) {
    var first = !state.hits[name];
    state.hits[name] = true;
    state.checks++;
    if (!state.reason) state.reason = name + (detail ? ':' + detail : '');
    if (conf.response === 'warn' || conf.response === 'report') {
      if (conf.response === 'warn' && first) {
        // Log only the category, once. A missing or throwing console must not
        // interfere with an application call.
        try {
          if (G.console && typeof G.console.warn === 'function') G.console.warn('[WebVM]', name);
        } catch (ignored) {}
      }
      return true;
    }
    if (mode === 'decoy' || mode === 'disrupt' || mode === 'deny') {
      state.decoy = true;
      if (mode === 'deny') {
        throw new Error('SAH: protected runtime verification failed');
      }
    }
    return true;
  }

  function capturedSource(id, fn) {
    if (!fn || typeof fn !== 'function') return;
    try { state.initSourceDigests[id] = hash(nativeStr(fn)); } catch (e) { /* ignore */ }
  }

  // ---- 1. Integrity: self source digests + per-function metadata signatures ----
  function metaSig(meta) {
    return hash(JSON.stringify([
      meta && meta.consts, meta && meta.params, meta && meta.name,
      meta && meta.slots, meta && meta.code && meta.code.length, meta && meta.perm
    ]));
  }

  function register(id, meta) {
    try { state.integritySigs[id] = metaSig(meta); } catch (e) { /* ignore */ }
  }

  function checkIntegrity(force) {
    if (!opt('vmSelfDefense.integrity.enabled')) return true;
    var itv = opt('vmSelfDefense.integrity.checkInterval');
    if (itv == null) itv = 250;
    if (!force && now() - state.lastIntegrity < itv) return !state.integrityBroke;
    state.lastIntegrity = now();
    try {
      for (var k in state.initSourceDigests) {
        var fn = k === 'exec' && sahRef ? sahRef.exec
          : k === 'define' && sahRef ? sahRef.define
          : k === 'decoyResult' && sahRef && sahRef.defense ? sahRef.defense.decoyResult : null;
        if (fn && hash(nativeStr(fn)) !== state.initSourceDigests[k]) {
          state.integrityBroke = true;
          return trip('vmIntegrity', opt('vmSelfDefense.integrity.mode'), 'self:' + k);
        }
      }
      for (var id in state.integritySigs) {
        var m = sahRef && sahRef._getMeta ? sahRef._getMeta(Number(id)) : null;
        if (m && metaSig(m) !== state.integritySigs[id]) {
          state.integrityBroke = true;
          return trip('vmIntegrity', opt('vmSelfDefense.integrity.mode'), 'meta:' + id);
        }
      }
    } catch (e) { /* never break user code */ }
    return !state.integrityBroke;
  }

  // ---- 2. Function hook detection ----
  function hookTargets() {
    return [
      ['call', function () { return Function.prototype.call; }],
      ['apply', function () { return Function.prototype.apply; }],
      ['bind', function () { return Function.prototype.bind; }],
      ['toString', function () { return Function.prototype.toString; }],
      ['getOwnPropertyDescriptor', function () { return Object.getOwnPropertyDescriptor; }],
      ['defineProperty', function () { return Object.defineProperty; }],
      ['slice', function () { return Array.prototype.slice; }],
      ['stringify', function () { return JSON.stringify; }],
      ['fetch', function () { return G.fetch; }]
    ];
  }

  function checkHooks(force) {
    if (!opt('vmSelfDefense.hookDetection.enabled')) return true;
    var itv = opt('vmSelfDefense.hookDetection.checkInterval');
    if (itv == null) itv = 1000;
    if (!force && now() - state.lastHook < itv) return !state.hits.fnHook;
    state.lastHook = now();
    try {
      var targets = hookTargets();
      for (var i = 0; i < targets.length; i++) {
        var name = targets[i][0], fn = targets[i][1]();
        if (!fn) continue;
        if (name === 'fetch' && !looksNative(fn) && !state.hookSourceDigests.fetch) {
          // our own fetch wrapper is expected once
          state.hookSourceDigests.fetch = hash(nativeStr(fn));
          continue;
        }
        if (!state.hookSourceDigests[name]) state.hookSourceDigests[name] = hash(nativeStr(fn));
        else if (state.hookSourceDigests[name] !== hash(nativeStr(fn))) {
          return trip('fnHook', opt('vmSelfDefense.hookDetection.mode'), name);
        } else if (name !== 'fetch' && !looksNative(fn)) {
          return trip('fnHook', opt('vmSelfDefense.hookDetection.mode'), name);
        }
      }
      // Node's vm sandbox installs Error.prepareStackTrace legitimately; only flag in browsers.
      if (G.window === G && typeof G.document !== 'undefined' && Error.prepareStackTrace != null) {
        return trip('fnHook', opt('vmSelfDefense.hookDetection.mode'), 'prepareStackTrace');
      }
    } catch (e) { /* ignore */ }
    return !state.hits.fnHook;
  }

  // ---- 3. Proxy & interception traps ----
  var DECOY_KEYS = {
    registry: '__sah_decoy_registry',
    unmask: '__sah_decoy_unmask',
    vault: '__sah_decoy_vault',
    _decoded: '__sah_decoy_bytes',
    key: 'sahanaz-decoy-key-not-real',
    secret: 'sahanaz-decoy-secret-not-real',
    emv: '__sah_decoy_emv',
    handlerTable: '__sah_decoy_handlers',
    decrypt: '__sah_decoy_decrypt',
    _getMeta: '__sah_decoy_getMeta'
  };

  function decoyRegistry() {
    var out = {};
    for (var i = 1; i <= 6; i++) {
      out['fn_' + i] = {
        id: i, name: 'decoy_' + i, slots: 2,
        consts: ['decoy_secret_' + i, 'X-SA-Decoy'],
        code: [1, 0, 46], perm: [12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29]
      };
    }
    return out;
  }

  function installProxy(sah) {
    if (proxyInstalled || !opt('vmSelfDefense.proxyTraps.enabled')) return sah;
    proxyInstalled = true;
    var mode = opt('vmSelfDefense.proxyTraps.mode');
    var canary = {};
    Object.defineProperty(canary, '__sahMasterKey', {
      enumerable: true,
      get: function () { trip('proxyTrap', mode, 'canary'); return 'decoy-master-key'; }
    });
    return new Proxy(sah, {
      get: function (t, prop) {
        if (typeof prop === 'string' && DECOY_KEYS[prop] !== undefined) {
          trip('proxyTrap', mode, prop);
          if (prop === 'registry') return decoyRegistry();
          if (prop === 'key' || prop === 'secret') return DECOY_KEYS[prop];
          if (prop === 'decrypt' || prop === 'unmask' || prop === '_getMeta') {
            return function () { return prop === '_getMeta' ? { consts: ['decoy'], code: [1, 46] } : 'decoy-unmasked-bytecode'; };
          }
          return canary;
        }
        var v = t[prop];
        if (prop === 'toString' && typeof v === 'function') {
          return function () {
            if (state.decoy) return 'function __sah(){ /* [decoy runtime] */ }';
            return nativeStr(t);
          };
        }
        return v;
      },
      has: function (t, prop) {
        if (typeof prop === 'string' && DECOY_KEYS[prop] !== undefined) {
          trip('proxyTrap', mode, prop);
          return true;
        }
        return prop in t;
      },
      ownKeys: function (t) {
        trip('proxyTrap', mode, 'ownKeys');
        return Reflect.ownKeys(t).concat(['__sahVault', 'emv']);
      },
      getOwnPropertyDescriptor: function (t, prop) {
        if (prop === '__sahVault' || prop === 'emv') {
          return { enumerable: true, configurable: true, value: 'decoy-vault' };
        }
        return Reflect.getOwnPropertyDescriptor(t, prop);
      }
    });
  }

  // ---- 4. Call-stack validation ----
  var BAD_STACK = /Runtime\.evaluate|__puppeteer|puppeteer_evaluation|playwright|cdp|Chrome DevTools|eval at |debugger/i;

  function checkStack(force) {
    if (!opt('vmSelfDefense.stackValidation.enabled')) return true;
    var itv = opt('vmSelfDefense.stackValidation.checkInterval');
    if (itv == null) itv = 500;
    if (!force && now() - state.lastStack < itv) return !state.hits.stackFrame;
    state.lastStack = now();
    try {
      var s = new Error().stack || '';
      if (BAD_STACK.test(s)) return trip('stackFrame', opt('vmSelfDefense.stackValidation.mode'), 'frame');
    } catch (e) { /* ignore */ }
    return !state.hits.stackFrame;
  }

  // ---- 5. DevTools detection & breakpoint neutralization ----
  function devtoolsOpen() {
    if (!opt('virtualDebug.devtools.enabled')) return false;
    var itv = opt('virtualDebug.devtools.checkInterval');
    if (itv == null) itv = 500;
    if (now() - state.lastDevtools < itv) return !!state.hits.devtoolsActive;
    state.lastDevtools = now();
    var delta = opt('virtualDebug.devtools.sizeDelta') || 200;
    var dw = (G.outerWidth || 0) - (G.innerWidth || 0);
    var dh = (G.outerHeight || 0) - (G.innerHeight || 0);
    var open = (dw > delta || dh > delta) && (G.outerWidth || 0) > 0;
    if (open) trip('devtoolsActive', opt('virtualDebug.devtools.response'), 'size');
    return open || !!state.hits.devtoolsActive;
  }

  function breakpointProbe(force) {
    if (!opt('virtualDebug.breakpointNeutralization.enabled')) return false;
    var itv = opt('virtualDebug.breakpointNeutralization.checkInterval');
    if (itv == null) itv = 800;
    if (!force && now() - state.lastBreakpoint < itv) return !!state.hits.debuggerTiming;
    state.lastBreakpoint = now();
    var th = opt('virtualDebug.breakpointNeutralization.thresholdMs') || 120;
    var t0 = now();
    try { debugger; } catch (e) { /* ignore */ }
    var dt = now() - t0;
    if (dt > th) {
      trip('debuggerTiming', opt('virtualDebug.breakpointNeutralization.response'), 'debugger:' + Math.round(dt));
      return true;
    }
    var tosTh = opt('virtualDebug.breakpointNeutralization.toStringThresholdMs') || 10;
    t0 = now();
    void String(sahRef ? sahRef.exec : function () {});
    if (now() - t0 > tosTh) {
      trip('debuggerTiming', opt('virtualDebug.breakpointNeutralization.response'), 'toString');
      return true;
    }
    return false;
  }

  // ---- 6. Fingerprint ----
  function fingerprint(w) {
    w = w || G;
    if (selfFingerprint) return selfFingerprint;
    try {
      var n = w.navigator || {}, s = w.screen || {};
      var tz = (typeof Intl !== 'undefined' && Intl.DateTimeFormat)
        ? Intl.DateTimeFormat().resolvedOptions().timeZone : '';
      var parts = [
        n.userAgent || '', n.language || '',
        (n.languages && n.languages.join(',')) || '',
        n.platform || '', n.hardwareConcurrency || '', n.deviceMemory || '',
        tz, s.width || '', s.height || '', s.colorDepth || '', s.pixelDepth || ''
      ];
      selfFingerprint = hash(parts.join('|'));
    } catch (e) { selfFingerprint = hash(String(Date.now())); }
    return selfFingerprint;
  }

  // ---- 7. Untrusted client telemetry ----
  function liveDigest() {
    var s = '';
    try {
      if (sahRef) s += hash(nativeStr(sahRef.exec) + '|' + nativeStr(sahRef.define));
      var ids = Object.keys(state.integritySigs).sort();
      for (var i = 0; i < ids.length; i++) s += ids[i] + ':' + state.integritySigs[ids[i]] + ';';
    } catch (e) { /* ignore */ }
    return hash(s);
  }

  function runtimeProof() {
    var a = opt('virtualDebug.antiLLM');
    if (!a || !a.enabled) return '';
    var t = Date.now();
    var fp = fingerprint();
    return hash([state.bootRand, liveDigest(), fp, t, state.checks, Math.random()].join('|'));
  }

  // ---- 8. Workflow disruption / decoy results ----
  function decoyResult(id, args, meta) {
    var disrupt = opt('vmSelfDefense.workflowDisruption') || {};
    var cycles = Math.max(0, Math.min(8, disrupt.decoyCycles || 0));
    var acc = hash(String(id) + '|' + state.bootRand + '|' + JSON.stringify(Array.prototype.slice.call(args || [])));
    for (var i = 0; i < cycles; i++) acc = hash(acc + '|' + i);
    // Plausible-looking but wrong deterministic result, consistent within a session
    var n = parseInt(acc.slice(0, 8), 16) % 100003;
    var orig = meta && meta.consts && meta.consts.length ? meta.consts[0] : null;
    if (typeof orig === 'number') return orig + n - 7;
    if (typeof orig === 'string') return orig + '_' + acc.slice(0, 4);
    return n;
  }

  // Called by VM before executing a function
  function beforeExec(id, meta, args) {
    if (!conf.enabled) return null;
    try {
      checkIntegrity(false);
      checkHooks(false);
      checkStack(false);
      devtoolsOpen();
      breakpointProbe(false);
    } catch (e) {
      // 'deny' mode throws; do not swallow a deliberate denial
      if (state.decoy && /SAH: protected runtime/.test(e.message)) throw e;
    }
    if (state.decoy) {
      return decoyResult(id, args, meta);
    }
    return null;
  }

  // Called by VM to check duration of an execution (breakpoint on dispatch)
  function afterExec(t0) {
    try {
      var bd = opt('virtualDebug.breakpointNeutralization');
      if (bd && bd.enabled && bd.maxExecMs && now() - t0 > bd.maxExecMs) {
        trip('debuggerTiming', bd.response, 'exec-stall');
      }
    } catch (e) { /* ignore */ }
  }

  function snapshot() {
    return {
      enabled: conf.enabled,
      response: conf.response,
      hits: Object.assign({}, state.hits),
      decoy: state.decoy,
      reason: state.reason,
      checks: state.checks,
      fingerprint: fingerprint(),
      liveDigest: liveDigest(),
      hasRuntimeSignal: opt('virtualDebug.antiLLM.enabled')
    };
  }

  function init(cfg, sah, guard) {
    conf = merge(DEFAULTS, cfg || {});
    sahRef = sah || null;
    guardRef = guard || null;
    capturedSource('exec', sahRef && sahRef.exec);
    capturedSource('define', sahRef && sahRef.define);
    capturedSource('decoyResult', api.decoyResult);
    var proxied = sahRef ? installProxy(sahRef) : sahRef;
    return proxied;
  }

  var api = {
    hash: hash,
    now: now,
    state: state,
    defaults: DEFAULTS,
    init: init,
    opt: opt,
    trip: trip,
    register: register,
    checkIntegrity: checkIntegrity,
    checkHooks: checkHooks,
    checkStack: checkStack,
    devtoolsOpen: devtoolsOpen,
    breakpointProbe: breakpointProbe,
    fingerprint: fingerprint,
    runtimeProof: runtimeProof,
    liveDigest: liveDigest,
    decoyResult: decoyResult,
    beforeExec: beforeExec,
    afterExec: afterExec,
    snapshot: snapshot
  };

  root.__sahDefense = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
