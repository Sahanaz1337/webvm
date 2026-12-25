'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { compileSource, buildMiniVmDefinition } = require('../compiler');
const { obfuscateAst } = require('../compiler/obfuscate');
const { resolveConfigObject, detectorConfigMaps } = require('../config/resolve');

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
  return path.posix.relative(fromDir, targetRel);
}

function injectTags(html, tags) {
  if (!tags || html.indexOf('sah-runtime.js') !== -1) return html;
  const headMatch = html.match(/<head[^>]*>/i);
  if (headMatch) {
    const at = headMatch.index + headMatch[0].length;
    return html.slice(0, at) + '\n' + tags + html.slice(at);
  }
  const bodyMatch = html.match(/<body[^>]*>/i);
  if (bodyMatch) {
    const at = bodyMatch.index + bodyMatch[0].length;
    return html.slice(0, at) + '\n' + tags + html.slice(at);
  }
  return tags + '\n' + html;
}

/**
 * Pack a front-end build output directory. Every config toggle is honored.
 * @param {object} opts { input, output, config }
 */
function pack(opts) {
  const input = path.resolve(opts.input);
  const output = path.resolve(opts.output);
  const config = resolveConfigObject(opts.config || {});
  if (!fs.existsSync(input)) throw new Error('input directory not found: ' + input);
  fs.mkdirSync(output, { recursive: true });

  const guardEnabled = !config.detectors || config.detectors.mode !== 'off';
  const vmEnabled = !!(config.vm && config.vm.enabled);
  const files = walk(input);
  const definitions = [];
  const htmlJobs = [];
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
      let outCode = code;
      if (vmEnabled) {
        const isa = config.vm.isa || {};
        const dbg = config.defense && config.defense.virtualDebug ? config.defense.virtualDebug : {};
        const decoyOn = isa.handlerDecoys !== false && (!dbg.decoyBytecode || dbg.decoyBytecode.enabled !== false);
        const decoyCount = decoyOn ? (typeof isa.handlerDecoys === 'number' ? isa.handlerDecoys : 16) : 0;
        const res = compileSource(code, {
          startId: nextId,
          nestedVM: !!(config.vm.nested && config.vm.nested.enabled),
          opcodeRandomization: isa.opcodeRandomization !== false,
          handlerDecoys: decoyCount,
          decoyBytecode: decoyCount,
          fileName: relPosix,
          selector: {
            include: config.vm.include || [],
            exclude: config.vm.exclude || [],
            scoreThreshold: config.vm.scoreThreshold || 0,
            coverage: config.vm.coverage === undefined ? 1 : config.vm.coverage
          }
        });
        nextId = res.nextId;
        if (res.count > 0) {
          for (const d of res.definitions) definitions.push(d);
          outCode = res.code;
          summary.transformed++;
          summary.virtualized += res.count;
        } else summary.skipped.push(relPosix);
      } else summary.skipped.push(relPosix);

      if (config.ast) {
        try {
          outCode = obfuscateAst(outCode, {
            stringArray: !!(config.ast.stringArray && config.ast.stringArray.enabled),
            stringEncoding: config.ast.stringArray ? config.ast.stringArray.encoding : undefined,
            stringThreshold: config.ast.stringArray ? config.ast.stringArray.threshold : 3,
            identifierRenaming: !!(config.ast.identifierRenaming && config.ast.identifierRenaming.enabled),
            identifierGenerator: config.ast.identifierRenaming ? config.ast.identifierRenaming.generator : 'hex',
            controlFlowFlattening: !!(config.ast.controlFlowFlattening && config.ast.controlFlowFlattening.enabled),
            cffThreshold: config.ast.controlFlowFlattening ? config.ast.controlFlowFlattening.threshold : 0.75,
            deadCode: !!(config.ast.deadCode && config.ast.deadCode.enabled),
            deadCodeRate: config.ast.deadCode ? config.ast.deadCode.rate : 0.2
          });
        } catch (e) { /* AST pass fallback: keep previous output */ }
      }
      fs.writeFileSync(outPath, outCode + '\n', 'utf8');
    } else if (ext === '.html') {
      const wantInline = !!(config.shell && config.shell.loaderStub && config.shell.loaderStub.inline);
      fs.writeFileSync(outPath, fs.readFileSync(srcPath, 'utf8'), 'utf8');
      htmlJobs.push({ outPath, relPosix, wantInline });
    } else {
      if (srcPath !== outPath) fs.copyFileSync(srcPath, outPath);
    }
  }

  // runtime bundle only when needed
  const needRuntime = vmEnabled || definitions.length > 0;
  const runtimePath = path.resolve(__dirname, '..', 'runtime', 'sah-runtime.js');
  const blake3Path = path.resolve(__dirname, '..', 'crypto', 'blake3.js');
  let runtimeSrc = '';
  if (needRuntime) {
    const defensePath = path.resolve(__dirname, '..', 'runtime', 'sah-defense.js');
    const defenseCfg = config.defense || null;
    const poly = config.shell && config.shell.loaderStub && config.shell.loaderStub.polymorphicPerBuild;
    const buildTag = poly ? '/* sah-build-' + crypto.randomBytes(8).toString('hex') + ' */\n' : '';
    runtimeSrc = buildTag + fs.readFileSync(blake3Path, 'utf8') + '\n' +
      fs.readFileSync(defensePath, 'utf8') + '\n' +
      'var __SAH_DEFENSE_CONFIG__ = ' + JSON.stringify(defenseCfg) + ';\n' +
      fs.readFileSync(runtimePath, 'utf8');
    const needsMini = definitions.some((d) => d.nested);
    let miniLine = '';
    if (needsMini) {
      const miniMeta = buildMiniVmDefinition(nextId, {
        opcodeRandomization: config.vm.isa ? config.vm.isa.opcodeRandomization : true
      });
      nextId = miniMeta.id + 1;
      definitions.push(miniMeta);
      miniLine = `\n__sah.setMiniId(${miniMeta.id});`;
    }
    const registrySrc = definitions.map((d) => `__sah.define(${d.id}, ${JSON.stringify(d)});`).join('\n') + miniLine;
    runtimeSrc += '\n' + registrySrc + '\n';
    fs.writeFileSync(path.join(output, 'sah-runtime.js'), runtimeSrc, 'utf8');
  }

  // guard runtime with embedded detector settings + protocol header + auto-init
  if (guardEnabled) {
    const guardSrc = fs.readFileSync(path.resolve(__dirname, '..', 'runtime', 'sah-guard.js'), 'utf8');
    const dm = detectorConfigMaps(config);
    const headerName = (config.protocol && config.protocol.attest && config.protocol.attest.header) || 'X-SA-Attest';
    const fpHeader = (config.protocol && config.protocol.fingerprintHeader && config.protocol.fingerprintHeader.enabled !== false && config.protocol.fingerprintHeader.name) || 'X-SA-Fp';
    const antiLLM = (config.defense && config.defense.virtualDebug && config.defense.virtualDebug.antiLLM) || {};
    const autoInit = `\n;(function(){if(typeof window==='undefined'||!window.__sahGuard)return;window.__SAH_GUARD__=window.__sahGuard.createClient(window,{enabledMap:${JSON.stringify(dm.enabledMap)},weights:${JSON.stringify(dm.weights)},headerName:${JSON.stringify(headerName)},fingerprintHeader:${JSON.stringify(fpHeader)},requireRuntimeProof:${antiLLM.enabled !== false},defenseConfig:${JSON.stringify(config.defense || null)}});window.__sahGuard.startSampling(window);window.__SAH_GUARD__.attach(window.fetch);})();`;
    fs.writeFileSync(path.join(output, 'sah-guard.js'), guardSrc + autoInit, 'utf8');
  }

  // HTML finalization
  for (const job of htmlJobs) {
    let html = fs.readFileSync(job.outPath, 'utf8');
    let tags = '';
    if (needRuntime) {
      if (job.wantInline) {
        const safeInline = runtimeSrc.replace(/<\/script/gi, '<\\/script');
        tags += `<script>${safeInline}</script>`;
      } else {
        tags += `<script src="${posixRel(job.relPosix, 'sah-runtime.js')}"></script>`;
      }
    }
    if (guardEnabled) tags += `<script src="${posixRel(job.relPosix, 'sah-guard.js')}"></script>`;
    html = injectTags(html, tags);
    fs.writeFileSync(job.outPath, html, 'utf8');
  }

  // manifest integrity
  if (config.shell && config.shell.enabled !== false && config.shell.integrity && config.shell.integrity.enabled !== false) {
    const manifest = {};
    for (const rel of walk(output)) {
      if (path.basename(rel) === 'sah-manifest.json') continue;
      manifest[rel.replace(/\\/g, '/')] = crypto.createHash('sha256').update(fs.readFileSync(path.join(output, rel))).digest('hex');
    }
    fs.writeFileSync(path.join(output, 'sah-manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  }

  return summary;
}

module.exports = { pack, injectTags };
