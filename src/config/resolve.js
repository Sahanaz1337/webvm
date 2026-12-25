'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const CFG_DIR = path.join(ROOT, 'root', 'sahanaz1337');

function readJson(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }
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
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!isObj(cur[parts[i]])) cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}

function deepMerge(base, patch) {
  const out = clone(base);
  for (const k of Object.keys(patch || {})) {
    if (isObj(patch[k]) && isObj(out[k])) out[k] = deepMerge(out[k], patch[k]);
    else out[k] = clone(patch[k]);
  }
  return out;
}

/**
 * Resolve effective config from user config:
 *   full defaults -> strength preset -> user fields that differ from full defaults -> overrides (dot paths)
 * Explicit `overrides` always win. Values explicitly changed in the file win over preset.
 */
function resolveConfigObject(userCfg = {}, opts = {}) {
  const full = readJson(path.join(CFG_DIR, 'sah.config.full.json'));
  const profiles = readJson(path.join(CFG_DIR, 'sah.profiles.json')).presets;
  const strength = opts.strength || userCfg.strength || 'standard';
  const preset = profiles[strength] || {};
  const base = clone(full);

  // apply preset flat overrides (dotted keys)
  for (const [k, v] of Object.entries(preset)) setPath(base, k, clone(v));

  // user fields differing from full template
  const fullFlat = flatten(full);
  const userFlat = flatten(userCfg);
  for (const [p, v] of Object.entries(userFlat)) {
    if (p === 'overrides' || p === 'strength' || p === 'locale' || p === 'version') continue;
    if (JSON.stringify(v) !== JSON.stringify(fullFlat[p])) setPath(base, p, clone(v));
  }
  // explicit overrides map always wins
  for (const [k, v] of Object.entries(userCfg.overrides || {})) setPath(base, k, clone(v));

  base.strength = strength;
  if (userCfg.locale) base.locale = userCfg.locale;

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
