/* Sahanaz WebVM guard runtime — detectors, weighted scoring, low-request attestation client.
 * Client never decides allow/deny by itself: it reports compact bits; the server recomputes the score.
 * Budget: at most 1 attest header per session (single-flight). No polling, no heartbeat.
 */
(function (root) {
  'use strict';

  var DEFAULT_WEIGHTS = {
    webdriver: 30, headlessUA: 30, plugins: 10, isTrusted: 15, envConsistency: 20,
    cdp: 35, stealthOverride: 25, behaviorEntropy: 25,
    devtools: 40, debuggerTiming: 30, stackCheck: 20,
    vmIntegrity: 45, fnHook: 35, proxyTrap: 30, stackFrame: 25,
    devtoolsActive: 35, antiLLM: 40
  };

  function nativeStr(fn) {
    try { return Function.prototype.toString.call(fn); } catch (e) { return ''; }
  }

  function looksNative(fn) {
    if (typeof fn !== 'function') return false;
    return nativeStr(fn).indexOf('[native code]') !== -1;
  }

  // Each detector returns { hit:boolean, detail?:string }. Pure-ish & wrapped by runDetectors.
  var DETECTORS = {
    webdriver: function (w) {
      try { return { hit: !!w.navigator.webdriver }; } catch (e) { return { hit: false }; }
    },
    headlessUA: function (w) {
      var ua = (w.navigator && w.navigator.userAgent) || '';
      return { hit: /HeadlessChrome|PhantomJS|jsdom|Puppeteer|Playwright/i.test(ua) };
    },
    plugins: function (w) {
      try {
        var p = w.navigator.plugins;
        return { hit: !p || typeof p.length !== 'number' || p.length === 0 };
      } catch (e) { return { hit: false }; }
    },
    isTrusted: function () { return { hit: false }; }, // requires event sampling; set externally via markUntrusted()
    envConsistency: function (w) {
      try {
        var n = w.navigator || {};
        var langs = n.languages && n.languages.length;
        var tz = (typeof Intl !== 'undefined') ? Intl.DateTimeFormat().resolvedOptions().timeZone : '';
        var inconsistent = false;
        if (n.language && langs === 0) inconsistent = true;
        if (!tz) inconsistent = true;
        if (w.outerWidth === 0 && w.innerWidth > 0) inconsistent = true;
        return { hit: inconsistent };
      } catch (e) { return { hit: false }; }
    },
    cdp: function (w) {
      // Canary: Proxy getter accessed with debugger/CDP stack inspection side effects
      var hit = false;
      try {
        var err = new Error();
        var stack = err.stack || '';
        if (/__puppeteer|playwright|cdp|Runtime\.evaluate/i.test(stack)) hit = true;
        var canary = new Proxy(function () {}, {
          apply: function () { return true; },
          get: function (t, k) { if (k === 'stack' || k === 'caller') hit = true; return undefined; }
        });
        void canary.stack;
      } catch (e) { /* ignore */ }
      return { hit: hit };
    },
    stealthOverride: function (w) {
      var hit = false;
      try {
        var webdriverDesc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(w.navigator), 'webdriver') ||
          Object.getOwnPropertyDescriptor(w.navigator, 'webdriver');
        if (webdriverDesc && webdriverDesc.get && !looksNative(webdriverDesc.get)) hit = true;
      } catch (e) { /* ignore */ }
      return { hit: hit };
    },
    behaviorEntropy: function (w) {
      // Sample mouse/key events once; score based on total trusted events within sample window.
      var state = w.__sah_behavior || { trusted: 0, synthetic: 0, samples: 0 };
      w.__sah_behavior = state;
      var suspicious = state.samples >= 3 && state.trusted === 0 && state.synthetic > 0;
      return { hit: suspicious };
    },
    devtools: function (w) {
      var d = (typeof root !== 'undefined' && root.__sahDefense) ? root.__sahDefense : null;
      if (d && d.opt && d.opt('virtualDebug.devtools.enabled')) {
        return { hit: !!d.devtoolsOpen() || !!(d.state && d.state.hits.devtoolsActive) };
      }
      var outer = (w.outerWidth || 0) - (w.innerWidth || 0);
      var outerH = (w.outerHeight || 0) - (w.innerHeight || 0);
      return { hit: outer > 200 || outerH > 200 };
    },
    debuggerTiming: function () {
      var d = (typeof root !== 'undefined' && root.__sahDefense) ? root.__sahDefense : null;
      if (d && d.state && d.state.hits.debuggerTiming) return { hit: true };
      return { hit: false };
    },
    stackCheck: function (w) {
      var d = (typeof root !== 'undefined' && root.__sahDefense) ? root.__sahDefense : null;
      if (d && d.state && d.state.hits.stackFrame) return { hit: true };
      try {
        var s = new Error().stack || '';
        return { hit: /eval at |anonymous\(\)|debugger/.test(s) };
      } catch (e) { return { hit: false }; }
    },
    // VM self-defense bits (from sah-defense.js when loaded)
    vmIntegrity: function () { return { hit: hitOf('vmIntegrity') }; },
    fnHook: function () { return { hit: hitOf('fnHook') }; },
    proxyTrap: function () { return { hit: hitOf('proxyTrap') }; },
    stackFrame: function () { return { hit: hitOf('stackFrame') }; },
    devtoolsActive: function () { return { hit: hitOf('devtoolsActive') }; },
    antiLLM: function () { return { hit: hitOf('antiLLM') || !!(defenseState() && (defenseState().decoy || defenseState().disrupted)) }; }
  };

  function defenseState() {
    var d = (typeof root !== 'undefined' && root.__sahDefense) ? root.__sahDefense : null;
    return d && d.state ? d.state : null;
  }

  function hitOf(name) {
    var s = defenseState();
    return !!(s && s.hits && s.hits[name]);
  }

  function runDetectors(w, enabledMap, weights) {
    var bits = {};
    var localScore = 0;
    for (var k in DETECTORS) {
      var enabled = !enabledMap || enabledMap[k] !== false;
      if (!enabled) continue;
      var r = { hit: false };
      try { r = DETECTORS[k](w) || r; } catch (e) { r = { hit: false }; }
      bits[k] = r.hit ? 1 : 0;
      if (r.hit) localScore += (weights && weights[k] != null ? weights[k] : DEFAULT_WEIGHTS[k] || 10);
    }
    return { bits: bits, localScore: localScore };
  }

  function markEventTrusted(w, isTrusted) {
    var state = w.__sah_behavior || { trusted: 0, synthetic: 0, samples: 0 };
    w.__sah_behavior = state;
    state.samples++;
    if (isTrusted) state.trusted++; else state.synthetic++;
  }

  // Client runtime: collect once, attach header once per session, handle 428 PoW once.
  function createClient(w, opts) {
    opts = opts || {};
    var enabledMap = opts.enabledMap || null;
    var weights = opts.weights || DEFAULT_WEIGHTS;
    var headerName = opts.headerName || 'X-SA-Attest';
    var fpName = opts.fingerprintHeader === false ? null : (opts.fingerprintHeader || 'X-SA-Fp');
    var requireProof = opts.requireRuntimeProof !== false;
    var defenseCfg = opts.defenseConfig || null;
    var state = { attested: false, inflight: false, localScore: 0 };

    function collect() {
      var d = (typeof root !== 'undefined' && root.__sahDefense) ? root.__sahDefense : null;
      if (d) {
        try { d.checkIntegrity(false); d.checkHooks(false); d.checkStack(false); d.devtoolsOpen(); } catch (e) { /* deny throws intentionally */ }
      }
      var res = runDetectors(w, enabledMap, weights);
      state.localScore = res.localScore;
      return res.bits;
    }

    function toB64Url(str) {
      var tbl = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
      var bytes = [], i;
      for (i = 0; i < str.length; i++) {
        var c = str.charCodeAt(i);
        if (c < 128) bytes.push(c);
        else if (c < 2048) bytes.push(192 | (c >> 6), 128 | (c & 63));
        else bytes.push(224 | (c >> 12), 128 | ((c >> 6) & 63), 128 | (c & 63));
      }
      var out = '';
      for (i = 0; i < bytes.length; i += 3) {
        var b0 = bytes[i], b1 = i + 1 < bytes.length ? bytes[i + 1] : 0, b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
        out += tbl[b0 >> 2] + tbl[((b0 & 3) << 4) | (b1 >> 4)];
        out += (i + 1 < bytes.length) ? tbl[((b1 & 15) << 2) | (b2 >> 6)] : '=';
        out += (i + 2 < bytes.length) ? tbl[b2 & 63] : '=';
      }
      return out.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }

    function buildAttestHeader() {
      var bits = collect();
      var d = (typeof root !== 'undefined' && root.__sahDefense) ? root.__sahDefense : null;
      var payload = {
        v: 2,
        b: bits,
        t: Date.now(),
        fph: d && fpName ? d.fingerprint() : undefined
      };
      if (d && requireProof && (!defenseCfg || !defenseCfg.virtualDebug || !defenseCfg.virtualDebug.antiLLM || defenseCfg.virtualDebug.antiLLM.enabled !== false)) {
        payload.r = d.runtimeProof();
      }
      if (d && d.state && (d.state.decoy || d.state.disrupted)) payload.d = 1;
      return toB64Url(JSON.stringify(payload));
    }

    function setHeader(headers, name, value) {
      try {
        if (headers && headers.set) headers.set(name, value);
        else {
          var h = Object.assign({}, headers || {});
          h[name] = value;
          return h;
        }
        return headers;
      } catch (e) { return headers; }
    }

    function attach(originalFetch) {
      if (typeof originalFetch !== 'function' || w.__sah_fetch_wrapped) return originalFetch;
      function wrappedFetch(input, init) {
        init = init ? Object.assign({}, init) : {};
        if (!state.attested && !state.inflight) {
          state.inflight = true;
          try {
            var d = (typeof root !== 'undefined' && root.__sahDefense) ? root.__sahDefense : null;
            if (d && fpName) init.headers = setHeader(init.headers, fpName, d.fingerprint());
            init.headers = setHeader(init.headers, headerName, buildAttestHeader());
            state.attested = true;
          } catch (e) { state.attested = true; }
          state.inflight = false;
        }
        return originalFetch.call(w, input, init);
      }
      w.fetch = wrappedFetch;
      w.__sah_fetch_wrapped = true;
      return wrappedFetch;
    }

    return { collect: collect, buildAttestHeader: buildAttestHeader, attach: attach, state: state };
  }

  function startSampling(w) {
    if (!w || typeof w.addEventListener !== 'function' || w.__sah_sampling) return;
    w.__sah_sampling = true;
    function onPtr(ev) { markEventTrusted(w, ev && ev.isTrusted); }
    w.addEventListener('pointerdown', onPtr, { passive: true });
    w.addEventListener('keydown', onPtr, { passive: true });
    w.addEventListener('mousemove', function (ev) {
      if (ev && ev.isTrusted) markEventTrusted(w, true);
    }, { passive: true });
  }

  var api = {
    DEFAULT_WEIGHTS: DEFAULT_WEIGHTS,
    DETECTORS: DETECTORS,
    runDetectors: runDetectors,
    markEventTrusted: markEventTrusted,
    startSampling: startSampling,
    createClient: createClient
  };

  root.__sahGuard = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
