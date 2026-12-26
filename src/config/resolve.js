'use strict';

const { assertConfig, options } = require('./validate');
const full = require('../../root/sahanaz1337/sah.config.full.json');
const { presets: profiles } = require('../../root/sahanaz1337/sah.profiles.json');

function isObj(v) { return v && typeof v === 'object' && !Array.isArray(v); }
function clone(v) { return JSON.parse(JSON.stringify(v)); }

function flatten(obj, prefix = '', out = {}) {
  for (const k of Object.keys(obj)) {
    const p = prefix ? prefix + '.' + k : k;
    if (isObj(obj[k]) && Object.keys(obj[k]).length > 0) flatten(obj[k], p, out);
    else out[p] = obj[k];
  }
  return out;
}

function setPath(obj, dotted, value) {
  const parts = dotted.split('.');
  if (parts.some(k => !k || ['__proto__', 'prototype', 'constructor'].includes(k))) throw new Error('Invalid config path');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!isObj(cur[parts[i]])) cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}

/**
 * Resolve effective config from user config:
 *   full defaults -> strength preset -> user fields that differ from full defaults -> overrides (dot paths)
 * Explicit `overrides` always win. Values explicitly changed in the file win over preset.
 */
function resolveProjectConfig(userCfg = {}, opts = {}) {
  assertConfig(userCfg);
  if (opts.strength !== undefined) assertConfig({ strength: opts.strength });
  const strength = opts.strength ?? userCfg.strength ?? full.strength;
  const preset = profiles[strength];
  const base = clone(full);
  const diagnostics = [];
  function apply(path, value, explicit) {
    const field = options.get(path);
    const source = explicit ? 'overrides.' + path : path;
    if (field.scope === 'legacy') {
      diagnostics.push({ path, code: 'ignored', message: source + ': legacy setting ignored' });
      return;
    }
    const alias = field.aliases && Object.hasOwn(field.aliases, value) ? field.aliases[value] : undefined;
    if (alias) {
      diagnostics.push({ path, code: 'alias', message: source + ': legacy name normalized to ' + alias });
      value = alias;
    }
    // A legacy non-default may normalize to a default that a preset replaces.
    // Retain that choice across a second resolution and later preset changes.
    const pin = alias && Object.values(profiles).some(profile => Object.hasOwn(profile, path));
    if (explicit || pin) base.overrides[path] = clone(value);
    if (explicit || pin || JSON.stringify(value) !== JSON.stringify(fullFlat[path])) setPath(base, path, clone(value));
  }

  // apply preset flat overrides (dotted keys)
  for (const [k, v] of Object.entries(preset)) {
    if (!options.has(k) || options.get(k).scope === 'legacy') throw new Error('Unsupported preset option: ' + k);
    setPath(base, k, clone(v));
  }

  // user fields differing from full template
  const fullFlat = flatten(full);
  const { overrides = {}, ...fields } = userCfg;
  const userFlat = flatten(fields);
  for (const [p, v] of Object.entries(userFlat)) {
    if (p === 'strength' || p === '$schema' || isObj(v)) continue;
    apply(p, v, false);
  }
  // explicit overrides map always wins
  for (const [k, v] of Object.entries(overrides)) apply(k, v, true);

  base.strength = strength;

  // Harmonize legacy/related toggles with the layered defense block
  if (base.defense) {
    if (base.ast && base.ast.selfDefending && base.ast.selfDefending.enabled === false) {
      base.defense.enabled = false;
    }
    if (base.vm && base.vm.antiDebugTiming && base.vm.antiDebugTiming.enabled === true) {
      base.defense.virtualDebug.breakpointNeutralization.enabled = true;
    }
  }
  assertConfig(base);
  if (base.protocol.pow.baseDifficulty > base.protocol.pow.maxDifficulty) {
    const message = 'protocol.pow.baseDifficulty must not exceed protocol.pow.maxDifficulty';
    throw Object.assign(new RangeError(message), { errors: [message] });
  }
  return { resolved: base, diagnostics };
}

function resolveConfigObject(userCfg, opts) {
  return resolveProjectConfig(userCfg, opts).resolved;
}

function optionScopes() {
  const result = {};
  for (const { path, scope } of options.values()) (result[scope] ??= []).push(path);
  return result;
}

// Only list gates known from configuration. Source-dependent outcomes belong
// to the actual build report, never the preview.
function inactiveOptions(cfg) {
  const inactive = {};
  const strict = cfg.defense.enabled && cfg.defense.virtualDebug.antiLLM.enabled &&
    cfg.defense.virtualDebug.antiLLM.requireRuntimeProof;
  for (const { path, scope } of options.values()) {
    if (scope === 'legacy') continue;
    if (!cfg.vm.enabled && (
      (path.startsWith('vm.') && path !== 'vm.enabled') ||
      path.startsWith('shell.loaderStub.') || path === 'defense.virtualDebug.decoyBytecode.enabled'
    )) inactive[path] = 'vm.enabled';
    if (cfg.detectors.mode === 'off' && path.startsWith('detectors.items.') && path.endsWith('.enabled')) {
      inactive[path] = 'detectors.mode';
    }
    const group = path.split('.')[1];
    if (path.startsWith('ast.') && !path.endsWith('.enabled') && !cfg.ast[group].enabled) {
      inactive[path] = 'ast.' + group + '.enabled';
    }
  }
  if (!cfg.defense.enabled) inactive['defense.response'] = 'defense.enabled';
  const diagnosticOnly = cfg.defense.response === 'report' || cfg.defense.response === 'warn';
  if (cfg.defense.enabled && diagnosticOnly) {
    for (const path of [
      'defense.vmSelfDefense.integrity.mode', 'defense.vmSelfDefense.hookDetection.mode',
      'defense.vmSelfDefense.proxyTraps.mode', 'defense.vmSelfDefense.stackValidation.mode',
      'defense.vmSelfDefense.workflowDisruption.mode',
      'defense.vmSelfDefense.workflowDisruption.decoyCycles',
      'defense.virtualDebug.devtools.response', 'defense.virtualDebug.breakpointNeutralization.response'
    ]) inactive[path] = 'defense.response';
  }
  if (cfg.defense.enabled && !diagnosticOnly && !cfg.defense.vmSelfDefense.workflowDisruption.enabled) {
    inactive['defense.vmSelfDefense.workflowDisruption.mode'] = 'defense.vmSelfDefense.workflowDisruption.enabled';
    inactive['defense.vmSelfDefense.workflowDisruption.decoyCycles'] = 'defense.vmSelfDefense.workflowDisruption.enabled';
  }
  if (!cfg.shell.enabled) inactive['shell.integrity.enabled'] = 'shell.enabled';
  if (cfg.vm.enabled && cfg.vm.include.length) {
    inactive['vm.coverage'] = inactive['vm.scoreThreshold'] = 'vm.include';
  }
  if (!cfg.protocol.fingerprintHeader.enabled) {
    inactive['protocol.fingerprintHeader.name'] = 'protocol.fingerprintHeader.enabled';
    inactive['protocol.token.bind.fingerprint'] = 'protocol.fingerprintHeader.enabled';
  }
  if (strict) inactive['protocol.pow.enabled'] = 'defense.virtualDebug.antiLLM.requireRuntimeProof';
  if (strict || !cfg.protocol.pow.enabled) {
    const gate = strict ? 'defense.virtualDebug.antiLLM.requireRuntimeProof' : 'protocol.pow.enabled';
    for (const name of ['protocol.pow.baseDifficulty', 'protocol.pow.maxDifficulty', 'protocol.challenge.status']) {
      inactive[name] = gate;
    }
  }
  if (!cfg.server.rateLimit.enabled) {
    inactive['server.rateLimit.perTokenPerMinute'] = 'server.rateLimit.enabled';
    inactive['server.rateLimit.perIpPerMinute'] = 'server.rateLimit.enabled';
  }
  return inactive;
}

function detectorConfigMaps(cfg) {
  const enabledMap = {};
  const weights = {};
  for (const [k, v] of Object.entries((cfg.detectors && cfg.detectors.items) || {})) {
    enabledMap[k] = v.enabled !== false;
    if (typeof v.weight === 'number') weights[k] = v.weight;
  }
  return { enabledMap, weights };
}

module.exports = { resolveConfigObject, resolveProjectConfig, optionScopes, inactiveOptions, detectorConfigMaps, flatten, setPath };
