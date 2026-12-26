'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { resolveConfigObject } = require('../config/resolve');

const reserved = ['sah-runtime.js', 'sah-guard.js', 'sah-manifest.json'];
function scan(root) {
  const files = new Map();
  const directories = new Set();
  function visit(dir, prefix) {
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name);
      const relative = prefix + name;
      if (name.includes('\\') || /^[a-z]:/i.test(relative)) throw new Error('Unsupported file name: ' + relative);
      const stat = fs.lstatSync(file);
      if (stat.isDirectory()) {
        directories.add(relative);
        visit(file, relative + '/');
      } else if (stat.isFile()) {
        files.set(relative, stat);
      } else throw new Error('Unsupported link or special file: ' + file);
    }
  }
  visit(root, '');
  return { files, directories };
}

function physicalPath(dir) {
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (stat) {
    if (!stat.isDirectory()) throw new Error('Expected directory: ' + dir);
    return fs.realpathSync(dir);
  }
  const parent = path.dirname(dir);
  if (parent === dir) throw new Error('Invalid directory: ' + dir);
  return path.join(physicalPath(parent), path.basename(dir));
}

function inside(parent, child) {
  const rel = path.relative(parent, child);
  return rel && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

function requirePath(dir, label) {
  if (typeof dir !== 'string' || !dir.trim()) throw new TypeError(label + ' must be a non-empty path');
  return path.resolve(dir);
}

function prepareBuild(opts) {
  const config = resolveConfigObject(opts.config);
  const input = requirePath(opts.input, 'input');
  const output = requirePath(opts.output, 'output');
  if (!fs.existsSync(input)) throw new Error('input directory not found: ' + input);
  if (opts.strict !== undefined && typeof opts.strict !== 'boolean') throw new TypeError('strict must be boolean');
  if (opts.maxBytes !== undefined && (!Number.isSafeInteger(opts.maxBytes) || opts.maxBytes < 0)) {
    throw new TypeError('maxBytes must be a non-negative integer');
  }
  const src = physicalPath(input);
  const dest = physicalPath(output);
  if (inside(src, dest) || inside(dest, src)) throw new Error('Input and output directories must not overlap');
  const inPlace = !path.relative(src, dest);
  const current = scan(src);
  const exists = fs.existsSync(dest);
  const previous = inPlace ? current : (exists ? scan(dest) : { files: new Map(), directories: new Set() });
  const collision = reserved.find(name => current.files.has(name) || current.directories.has(name));
  if (collision) throw new Error('Reserved file in input: ' + collision + '. Start with a fresh build.');

  const vmEnabled = config.vm.enabled;
  const guardEnabled = config.detectors.mode !== 'off';
  const astEnabled = ['stringArray', 'identifierRenaming', 'controlFlowFlattening', 'deadCode']
    .some(key => config.ast[key].enabled);
  const generated = [];
  if (vmEnabled) generated.push('sah-runtime.js');
  if (guardEnabled) generated.push('sah-guard.js');
  if (config.shell.enabled && config.shell.integrity.enabled) generated.push('sah-manifest.json');
  const written = new Set([...current.files.keys(), ...generated]);
  for (const name of written) {
    if (previous.directories.has(name)) throw new Error('File would replace a directory: ' + name);
  }
  for (const name of current.directories) {
    if (previous.files.has(name)) throw new Error('Directory would replace a file: ' + name);
  }
  const warnings = [];
  for (const name of previous.files.keys()) {
    if (!written.has(name)) warnings.push('Pre-existing output left untouched: ' + name);
  }

  const entries = [];
  let inputBytes = 0;
  for (const [name, { size: bytes }] of current.files) {
    const ext = path.posix.extname(name).toLowerCase();
    let action = inPlace ? 'keep' : 'copy';
    if (ext === '.js' && (vmEnabled || astEnabled)) action = 'javascript';
    if (ext === '.html' && (vmEnabled || guardEnabled)) action = 'html';
    inputBytes += bytes;
    entries.push({ path: name, bytes, action });
  }
  const plan = { input, output, inPlace, files: entries.length, inputBytes, generated, entries, warnings };
  return { plan, config, vmEnabled, guardEnabled, astEnabled, src, dest, exists, previous };
}

function planBuild(options) {
  return prepareBuild(options).plan;
}

module.exports = { planBuild, prepareBuild };
