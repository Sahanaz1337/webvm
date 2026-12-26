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
    disrupted: false,
    denied: false,
    reason: '',
    bootAt: Date.now(),
    bootRand: bootRand,
    checks: 0,
    decoyExecutions: 0,
    decoySteps: 0,
    disruption: {
      active: false,
      mode: 'decoy',
      epoch: 0,
      events: 0,
      decoyRuns: 0,
      disruptedCalls: 0,
      deniedCalls: 0,
      lastTargetId: null
    },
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

  function workflowConfig() {
    var wf = opt('vmSelfDefense.workflowDisruption') || {};
    var cycles = typeof wf.decoyCycles === 'number' ? wf.decoyCycles : 2;
    return {
      enabled: wf.enabled !== false,
      mode: wf.mode || 'decoy',
      decoyCycles: Math.max(0, Math.min(8, cycles))
    };
  }

  function resolveAction(mode) {
    var globalResp = conf.response || 'perCheck';
    if (globalResp === 'report' || globalResp === 'warn') return globalResp;
    if (globalResp === 'perCheck') return mode || 'report';
    // Global active policies ('decoy' | 'disrupt' | 'deny') preserve explicit
    // per-check 'report' downgrades (e.g. stackValidation on benign filenames).
    if (mode === 'report') return 'report';
    if (!mode) return globalResp;
    if (globalResp === 'deny') return 'deny';
    if (globalResp === 'disrupt') return mode === 'deny' ? 'deny' : 'disrupt';
    return mode;
  }

  function safeSerialize(args) {
    var parts = [];
    var len = args ? args.length : 0;
    for (var i = 0; i < len && i < 8; i++) {
      var v = args[i];
      var tv = typeof v;
      if (v === null) parts.push('null');
      else if (tv === 'undefined') parts.push('undef');
      else if (tv === 'bigint') parts.push(v.toString() + 'n');
      else if (tv === 'number' || tv === 'boolean' || tv === 'string') parts.push(tv + ':' + String(v).slice(0, 64));
      else if (tv === 'symbol') parts.push('sym');
      else if (tv === 'function') parts.push('fn:' + (v.name || ''));
      else {
        try { parts.push(JSON.stringify(v).slice(0, 128)); }
        catch (e) { parts.push('obj:' + Object.prototype.toString.call(v)); }
      }
    }
    return parts.join(',');
  }

  function denyError() {
    return new Error('SAH: protected runtime verification failed');
  }

  /** Apply global response policy and workflow disruption strategy. */
  function trip(name, mode, detail) {
    var first = !state.hits[name];
    state.hits[name] = true;
    state.checks++;
    if (!state.reason) state.reason = name + (detail ? ':' + detail : '');
    var action = resolveAction(mode);
    if (action === 'report' || action === 'warn') {
      if (action === 'warn' && first) {
        // Log only the category, once. A missing or throwing console must not
        // interfere with an application call.
        try {
          if (G.console && typeof G.console.warn === 'function') G.console.warn('[WebVM]', name);
        } catch (ignored) {}
      }
      return true;
    }
    var wf = workflowConfig();
    var effective = action;
    if (wf.enabled && (effective === 'decoy' || effective === 'disrupt')) {
      if (wf.mode === 'disrupt') effective = 'disrupt';
      else if (wf.mode === 'deny') effective = 'deny';
      else if (wf.mode === 'report' && name === 'workflowDisruption') {
        state.disruption.events++;
        state.disruption.mode = 'report';
        return true;
      }
    }
    if (effective === 'decoy' || effective === 'disrupt' || effective === 'deny') {
      state.decoy = true;
      state.disruption.events++;
      if (effective === 'disrupt') {
        state.disrupted = true;
        state.disruption.active = true;
        state.disruption.mode = 'disrupt';
      } else if (effective === 'decoy') {
        state.disruption.mode = wf.enabled ? wf.mode : 'decoy';
      }
      if (effective === 'deny') {
        state.denied = true;
        state.disruption.active = true;
        state.disruption.mode = 'deny';
        state.disruption.deniedCalls++;
        throw denyError();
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
      meta && meta.slots, meta && meta.code && meta.code.length,
      meta && meta.perm, meta && meta.vmap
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
    var ep = state.disrupted ? (++state.disruption.epoch) : 0;
    for (var i = 1; i <= 6; i++) {
      var salt = ep ? '_' + hash('reg|' + state.bootRand + '|' + ep + '|' + i).slice(0, 6) : '';
      var perm = [];
      for (var p = 0; p < 18; p++) perm.push((12 + p + ep * 3 + i) % 72);
      out['fn_' + i] = {
        id: i, name: 'decoy_' + i, slots: 2 + (ep % 4),
        consts: ['decoy_secret_' + i + salt, 'X-SA-Decoy' + salt],
        code: [1, ep & 15, 46], perm: perm
      };
    }
    if (ep > 0) {
      var phantomKey = 'fn_ep_' + ep;
      out[phantomKey] = {
        id: 1000 + ep,
        name: 'phantom_' + hash('ph|' + ep).slice(0, 6),
        slots: 3,
        consts: ['__sah_phantom_' + hash('pk|' + state.bootRand + '|' + ep).slice(0, 8)],
        code: [0, 0, 46],
        perm: [46, 0, 1]
      };
    }
    return out;
  }

  function installProxy(sah) {
    if (proxyInstalled || !opt('vmSelfDefense.proxyTraps.enabled')) return sah;
    proxyInstalled = true;
    var canary = {};
    Object.defineProperty(canary, '__sahMasterKey', {
      enumerable: true,
      get: function () {
        trip('proxyTrap', opt('vmSelfDefense.proxyTraps.mode'), 'canary');
        return state.disrupted
          ? 'decoy-master-key-' + hash('mk|' + state.bootRand + '|' + (++state.disruption.epoch)).slice(0, 8)
          : 'decoy-master-key';
      }
    });
    return new Proxy(sah, {
      get: function (t, prop) {
        if (typeof prop === 'string' && DECOY_KEYS[prop] !== undefined) {
          trip('proxyTrap', opt('vmSelfDefense.proxyTraps.mode'), prop);
          if (prop === 'registry') return decoyRegistry();
          if (prop === 'key' || prop === 'secret') {
            return state.disrupted
              ? DECOY_KEYS[prop] + '-' + hash(prop + '|' + (++state.disruption.epoch)).slice(0, 6)
              : DECOY_KEYS[prop];
          }
          if (prop === 'decrypt' || prop === 'unmask' || prop === '_getMeta') {
            return function () {
              if (prop === '_getMeta') {
                var ep = state.disrupted ? (++state.disruption.epoch) : 0;
                return ep
                  ? { consts: ['decoy_' + ep], code: [1, ep & 7, 46] }
                  : { consts: ['decoy'], code: [1, 46] };
              }
              return state.disrupted
                ? 'decoy-unmasked-bytecode-' + hash('um|' + state.bootRand + '|' + (++state.disruption.epoch)).slice(0, 8)
                : 'decoy-unmasked-bytecode';
            };
          }
          return canary;
        }
        var v = t[prop];
        if (prop === 'toString' && typeof v === 'function') {
          return function () {
            if (state.disrupted) return 'function __sah_' + hash('ts|' + (++state.disruption.epoch)).slice(0, 6) + '(){ /* [disrupted runtime] */ }';
            if (state.decoy) return 'function __sah(){ /* [decoy runtime] */ }';
            return nativeStr(t);
          };
        }
        return v;
      },
      has: function (t, prop) {
        if (typeof prop === 'string' && DECOY_KEYS[prop] !== undefined) {
          trip('proxyTrap', opt('vmSelfDefense.proxyTraps.mode'), prop);
          return true;
        }
        return prop in t;
      },
      ownKeys: function (t) {
        trip('proxyTrap', opt('vmSelfDefense.proxyTraps.mode'), 'ownKeys');
        var extra = state.disrupted
          ? ['__sahVault', 'emv', '__sahEpoch_' + (state.disruption.epoch + 1)]
          : ['__sahVault', 'emv'];
        return Reflect.ownKeys(t).concat(extra);
      },
      getOwnPropertyDescriptor: function (t, prop) {
        if (prop === '__sahVault' || prop === 'emv' || (typeof prop === 'string' && prop.indexOf('__sahEpoch_') === 0)) {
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
  function pickTemplateConst(meta) {
    var consts = meta && meta.consts;
    if (!consts || !consts.length) return null;
    for (var i = 0; i < consts.length; i++) {
      var c = consts[i];
      if (typeof c === 'string' && c.indexOf('__sah_decoy_key_') === 0) continue;
      if (typeof c === 'number' || typeof c === 'string' || typeof c === 'boolean') return c;
    }
    return null;
  }

  function decoyResult(id, args, meta, rawDecoyValue) {
    var wf = workflowConfig();
    var disrupting = state.disrupted || (wf.enabled && wf.mode === 'disrupt');
    var cycles = wf.enabled
      ? (disrupting ? Math.max(2, Math.min(8, (wf.decoyCycles || 2) * 2)) : wf.decoyCycles)
      : 0;
    var seed = String(id) + '|' + state.bootRand + '|' + safeSerialize(args);
    if (rawDecoyValue !== undefined) seed += '|raw:' + String(rawDecoyValue).slice(0, 128);
    if (disrupting) {
      state.disrupted = true;
      state.disruption.active = true;
      state.disruption.mode = 'disrupt';
      state.disruption.epoch++;
      state.disruption.disruptedCalls++;
      state.disruption.lastTargetId = id;
      state.hits.antiLLM = true;
      seed += '|epoch:' + state.disruption.epoch;
    } else {
      state.disruption.decoyRuns++;
      state.disruption.lastTargetId = id;
    }
    var acc = hash(seed);
    for (var i = 0; i < cycles; i++) acc = hash(acc + '|' + i);
    // Plausible-looking wrong result: stable in decoy mode, drifting across calls in disrupt mode.
    var n = parseInt(acc.slice(0, 8), 16) % 100003;
    var orig = pickTemplateConst(meta);
    if (typeof orig === 'number') return orig + n - 7;
    if (typeof orig === 'string') return orig + '_' + acc.slice(0, 4);
    if (typeof orig === 'boolean') return (n & 1) === 1;
    return n;
  }

  function finalizeDecoy(id, args, meta, rawDecoyValue, steps) {
    state.decoyExecutions++;
    state.decoySteps += (steps || 0);
    var wf = workflowConfig();
    if (wf.enabled && wf.mode === 'deny') {
      state.denied = true;
      state.disruption.active = true;
      state.disruption.mode = 'deny';
      state.disruption.deniedCalls++;
      throw denyError();
    }
    return decoyResult(id, args, meta, rawDecoyValue);
  }

  function shouldDecoy(id, meta, args) {
    if (!conf.enabled) return false;
    try {
      checkIntegrity(false);
      checkHooks(false);
      checkStack(false);
      devtoolsOpen();
      breakpointProbe(false);
    } catch (e) {
      // 'deny' mode throws; do not swallow a deliberate denial
      if ((state.decoy || state.denied) && /SAH: protected runtime/.test(e.message)) throw e;
    }
    if (state.denied) throw denyError();
    return !!(state.decoy || state.disrupted);
  }

  // Called by VM before executing a function (kept for backward compatibility)
  function beforeExec(id, meta, args) {
    if (!shouldDecoy(id, meta, args)) return null;
    return finalizeDecoy(id, args, meta, undefined, 0);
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
    var wf = workflowConfig();
    return {
      enabled: conf.enabled,
      response: conf.response,
      hits: Object.assign({}, state.hits),
      decoy: state.decoy,
      disrupted: state.disrupted,
      denied: state.denied,
      reason: state.reason,
      checks: state.checks,
      decoyExecutions: state.decoyExecutions,
      decoySteps: state.decoySteps,
      workflowDisruption: {
        enabled: wf.enabled,
        mode: wf.mode,
        decoyCycles: wf.decoyCycles,
        active: state.disruption.active,
        epoch: state.disruption.epoch,
        events: state.disruption.events,
        decoyRuns: state.disruption.decoyRuns,
        disruptedCalls: state.disruption.disruptedCalls,
        deniedCalls: state.disruption.deniedCalls,
        lastTargetId: state.disruption.lastTargetId
      },
      fingerprint: fingerprint(),
      liveDigest: liveDigest(),
      hasRuntimeSignal: opt('virtualDebug.antiLLM.enabled')
    };
  }

  function init(cfg, sah, guard) {
    conf = merge(DEFAULTS, cfg || {});
    var wf = workflowConfig();
    state.disruption.mode = wf.mode;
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
    shouldDecoy: shouldDecoy,
    finalizeDecoy: finalizeDecoy,
    beforeExec: beforeExec,
    afterExec: afterExec,
    snapshot: snapshot
  };

  root.__sahDefense = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
