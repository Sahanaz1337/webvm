'use strict';

const { assertConfig } = require('./validate');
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
function resolveConfigObject(userCfg = {}, opts = {}) {
  assertConfig(userCfg);
  if (opts.strength !== undefined) assertConfig({ strength: opts.strength });
  const strength = opts.strength ?? userCfg.strength ?? full.strength;
  const preset = profiles[strength];
  const base = clone(full);

  // apply preset flat overrides (dotted keys)
  for (const [k, v] of Object.entries(preset)) setPath(base, k, clone(v));

  // user fields differing from full template
  const fullFlat = flatten(full);
  const { overrides = {}, ...fields } = userCfg;
  const userFlat = flatten(fields);
  for (const [p, v] of Object.entries(userFlat)) {
    if (p === 'strength' || isObj(v)) continue;
    if (JSON.stringify(v) !== JSON.stringify(fullFlat[p])) setPath(base, p, clone(v));
  }
  // explicit overrides map always wins
  base.overrides = clone(overrides);
  for (const [k, v] of Object.entries(overrides)) setPath(base, k, clone(v));

  base.strength = strength;

  // Harmonize legacy/related toggles with the layered defense block
  if (base.defense) {
    if (base.ast && base.ast.selfDefending && base.ast.selfDefending.enabled === false) {
      base.defense.enabled = false;
    }
    if (base.vm && base.vm.antiDebugTiming && base.vm.antiDebugTiming.enabled === true) {
      base.defense.virtualDebug.breakpointNeutralization.enabled = true;
    }
    if (base.protocol && base.protocol.fingerprintHeader) {
      base.defense.virtualDebug.fingerprint.headerName = base.protocol.fingerprintHeader.name || 'X-SA-Fp';
      if (base.protocol.fingerprintHeader.enabled === false) base.defense.virtualDebug.fingerprint.enabled = false;
    }
  }
  assertConfig(base);
  return base;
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

module.exports = { resolveConfigObject, detectorConfigMaps, flatten, setPath };
