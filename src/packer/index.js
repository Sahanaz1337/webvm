'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { compileSource, buildMiniVmDefinition } = require('../compiler');
const { obfuscateAst } = require('../compiler/obfuscate');

function walk(dir, base = dir, out = []) {
  for (const name of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p, base, out);
    else out.push(path.relative(base, p));
  }
  return out;
}

function posixRel(fromFile, targetRel) {
  const fromDir = path.posix.dirname(fromFile.replace(/\\/g, '/'));
  const rel = path.posix.relative(fromDir, targetRel);
  return rel.startsWith('.') ? rel : rel;
}

function injectRuntime(html, tags) {
  const tag = tags;
  const headMatch = html.match(/<head[^>]*>/i);
  if (html.indexOf('sah-runtime.js') !== -1) return html;
  if (headMatch) {
    const at = headMatch.index + headMatch[0].length;
    return html.slice(0, at) + '\n' + tag + html.slice(at);
  }
  const bodyMatch = html.match(/<body[^>]*>/i);
  if (bodyMatch) {
    const at = bodyMatch.index + bodyMatch[0].length;
    return html.slice(0, at) + '\n' + tag + html.slice(at);
  }
  return tag + '\n' + html;
}

/**
 * Pack a front-end build output directory.
 * @param {object} opts { input, output, config }
 */
function pack(opts) {
  const input = path.resolve(opts.input);
  const output = path.resolve(opts.output);
  const config = opts.config || {};
  if (!fs.existsSync(input)) throw new Error('input directory not found: ' + input);
  fs.mkdirSync(output, { recursive: true });

  const guardEnabled = !config.detectors || config.detectors.mode !== 'off';
  const files = walk(input);
  const definitions = [];
  const summary = { files: 0, transformed: 0, virtualized: 0, skipped: [], manifest: {} };
  let nextId = 1;

  for (const rel of files) {
    const srcPath = path.join(input, rel);
    const outPath = path.join(output, rel);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const relPosix = rel.replace(/\\/g, '/');
    const ext = path.extname(rel).toLowerCase();
    summary.files++;

    if (ext === '.js' && relPosix !== 'sah-runtime.js' && relPosix !== 'sah-guard.js') {
      const code = fs.readFileSync(srcPath, 'utf8');
      const useNested = !!(config.vm && config.vm.nested && config.vm.nested.enabled);
      const res = compileSource(code, { startId: nextId, nestedVM: useNested });
      nextId = res.nextId;
      let outCode = code;
      if (res.count > 0) {
        for (const d of res.definitions) definitions.push(d);
        outCode = res.code;
        summary.transformed++;
        summary.virtualized += res.count;
      } else {
        summary.skipped.push(relPosix);
      }
      if (config.ast) {
        try {
          outCode = obfuscateAst(outCode, {
            stringArray: !!(config.ast.stringArray && config.ast.stringArray.enabled),
            stringThreshold: config.ast.stringArray ? config.ast.stringArray.threshold : 3,
            identifierRenaming: !!(config.ast.identifierRenaming && config.ast.identifierRenaming.enabled)
          });
        } catch (e) {
          // AST pass failure never breaks the build: fall back to VM-only output
        }
      }
      fs.writeFileSync(outPath, outCode + '\n', 'utf8');
    } else if (ext === '.html') {
      const html = fs.readFileSync(srcPath, 'utf8');
      const relScript = posixRel(relPosix, 'sah-runtime.js');
      let tags = `<script src="${relScript}"></script>`;
      if (guardEnabled) {
        const relGuard = posixRel(relPosix, 'sah-guard.js');
        tags += `<script src="${relGuard}"></script>`;
      }
      fs.writeFileSync(outPath, injectRuntime(html, tags), 'utf8');
    } else {
      if (srcPath !== outPath) fs.copyFileSync(srcPath, outPath);
    }

    const data = fs.readFileSync(outPath);
    summary.manifest[relPosix] = crypto.createHash('sha256').update(data).digest('hex');
  }

  const runtimePath = path.resolve(__dirname, '..', 'runtime', 'sah-runtime.js');
  const blake3Path = path.resolve(__dirname, '..', 'crypto', 'blake3.js');
  const runtimeSrc = fs.readFileSync(blake3Path, 'utf8') + '\n' + fs.readFileSync(runtimePath, 'utf8');
  const needsMini = definitions.some((d) => d.nested);
  let miniLine = '';
  if (needsMini) {
    const miniMeta = buildMiniVmDefinition(nextId);
    nextId = miniMeta.id + 1;
    definitions.push(miniMeta);
    miniLine = `\n__sah.setMiniId(${miniMeta.id});`;
  }
  const registrySrc = definitions.map((d) => `__sah.define(${d.id}, ${JSON.stringify(d)});`).join('\n') + miniLine;
  fs.writeFileSync(path.join(output, 'sah-runtime.js'), runtimeSrc + '\n' + registrySrc + '\n', 'utf8');
  if (guardEnabled) {
    fs.copyFileSync(path.resolve(__dirname, '..', 'runtime', 'sah-guard.js'), path.join(output, 'sah-guard.js'));
  }

  if (config.shell && config.shell.integrity && config.shell.integrity.enabled !== false) {
    fs.writeFileSync(path.join(output, 'sah-manifest.json'), JSON.stringify(summary.manifest, null, 2), 'utf8');
  }
  return summary;
}

module.exports = { pack, injectRuntime };
