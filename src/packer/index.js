'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { detectorConfigMaps } = require('../config/resolve');
const { prepareBuild, planBuild } = require('./plan');
const { publishBuild } = require('./publish');
const { injectTags } = require('./html');
const { verifyManifest, hashFile } = require('./verify');
const { performance } = require('node:perf_hooks');

function posixRel(fromFile, targetRel) {
  const fromDir = path.posix.dirname(fromFile.replace(/\\/g, '/'));
  return path.posix.relative(fromDir, targetRel);
}

function checkWarnings(strict, warnings) {
  if (strict && warnings.length) {
    const error = new Error('Strict build failed: ' + warnings.join('\n'));
    error.errors = [...warnings];
    throw error;
  }
}

function pack(options) {
  const start = performance.now();
  const build = prepareBuild(options);
  const { plan } = build;
  checkWarnings(options.strict, plan.warnings);
  const unchanged = plan.inPlace && !plan.generated.length && plan.entries.every(e => e.action === 'keep');
  const summary = unchanged ? render(build, build.src, options).summary :
    publishBuild(build, stage => render(build, stage, options));
  summary.durationMs = Math.round((performance.now() - start) * 100) / 100;
  return summary;
}

function render(build, output, options) {
  const { src: input, plan, config, vmEnabled, guardEnabled, astEnabled } = build;
  const staged = new Set();
  const definitions = [];
  const htmlJobs = [];
  const summary = {
    files: plan.files, transformed: 0, virtualized: 0, skipped: [], manifest: Object.create(null),
    coverage: { total: 0, nested: 0, single: 0, fallback: 0, skipped: 0, functions: [], dynamicScopeFiles: [] },
    diagnostics: plan.diagnostics,
    generated: [], warnings: [...plan.warnings], inPlace: plan.inPlace,
    preservedScripts: plan.preservedScripts, inputBytes: plan.inputBytes, outputBytes: 0
  };
  let nextId = 1;

  for (const { path: relPosix, action } of plan.entries) {
    const srcPath = path.join(input, relPosix);
    const outPath = path.join(output, relPosix);
    if (action === 'copy' || action === 'keep') {
      if (/\.m?js$/i.test(relPosix)) summary.skipped.push(relPosix);
      if (action === 'keep') continue;
    }
    staged.add(relPosix);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    if (action === 'copy') {
      fs.copyFileSync(srcPath, outPath);
      continue;
    }
    if (action === 'html') {
      htmlJobs.push({ srcPath, outPath, relPosix, wantInline: config.shell.loaderStub.inline });
      continue;
    }
    try {
      const code = fs.readFileSync(srcPath, 'utf8');
      let outCode = code;
      let dynamicScope = false;
      let allNative = false;
      if (vmEnabled) {
        const isa = config.vm.isa || {};
        const dbg = config.defense && config.defense.virtualDebug ? config.defense.virtualDebug : {};
        const decoyOn = isa.handlerDecoys !== false && (!dbg.decoyBytecode || dbg.decoyBytecode.enabled !== false);
        const decoyCount = decoyOn ? (typeof isa.handlerDecoys === 'number' ? isa.handlerDecoys : 16) : 0;
        const { compileSource } = require('../compiler');
        const res = compileSource(code, {
          startId: nextId,
          nestedVM: !!(config.vm.nested && config.vm.nested.enabled),
          opcodeRandomization: isa.opcodeRandomization !== false,
          handlerVariants: isa.handlerVariants,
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
        dynamicScope = res.dynamicScope;
        // If every function had to stay native, AST rewriting can still change
        // source text and add observable global reads to an untouched call.
        allNative = res.coverage.total > 0 && res.coverage.total === res.coverage.fallback;
        for (const key of ['total', 'nested', 'single', 'fallback', 'skipped']) {
          summary.coverage[key] += res.coverage[key];
        }
        for (const fn of res.coverage.functions) summary.coverage.functions.push({ file: relPosix, ...fn });
        if (res.count > 0) {
          for (const d of res.definitions) definitions.push(d);
          outCode = res.code;
          summary.transformed++;
          summary.virtualized += res.count;
        } else summary.skipped.push(relPosix);
      } else summary.skipped.push(relPosix);

      if (astEnabled && !vmEnabled) {
        try { dynamicScope = require('../compiler').hasDynamicScope(code); }
        catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          summary.warnings.push('AST transformation skipped: ' + relPosix);
          fs.copyFileSync(srcPath, outPath);
          continue;
        }
      }
      if (dynamicScope || allNative) {
        if (dynamicScope) summary.coverage.dynamicScopeFiles.push(relPosix);
        // Lexical operations retain their original bindings. Skip renaming
        // and keep the existing fail-on-fallback check for native scope use.
        if (dynamicScope && outCode !== code) fs.writeFileSync(outPath, outCode, 'utf8');
        else fs.copyFileSync(srcPath, outPath);
        continue;
      }
      if (astEnabled) {
        try {
          const { obfuscateAst } = require('../compiler/obfuscate');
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
        } catch {
          summary.warnings.push('AST transformation skipped: ' + relPosix);
        }
      }
      fs.writeFileSync(outPath, outCode + '\n', 'utf8');
    } catch (cause) {
      throw new Error('Could not process ' + relPosix + ': ' + cause.message, { cause });
    }
  }

  const { coverage } = summary;
  if (coverage.total !== coverage.nested + coverage.single + coverage.fallback + coverage.skipped ||
      summary.virtualized !== coverage.nested + coverage.single) {
    throw new Error('Inconsistent function coverage');
  }
  if (options.failOnFallback && (coverage.fallback || coverage.dynamicScopeFiles.length ||
      summary.warnings.some(msg => msg.startsWith('AST transformation skipped:')))) {
    const error = new Error('Native fallback detected before publication');
    error.errors = [error.message, ...coverage.functions.filter(fn => fn.status === 'fallback')
      .map(fn => fn.file + ':' + fn.line + ':' + fn.column + ' ' + fn.reason),
      ...coverage.dynamicScopeFiles.map(file => file + ': dynamic scope'),
      ...summary.warnings.filter(msg => msg.startsWith('AST transformation skipped:'))];
    error.coverage = coverage;
    throw error;
  }

  // runtime bundle only when needed
  const needRuntime = vmEnabled || definitions.length > 0;
  const runtimePath = path.resolve(__dirname, '..', 'runtime', 'sah-runtime.js');
  const blake3Path = path.resolve(__dirname, '..', 'crypto', 'blake3.js');
  let runtimeSrc = '';
  if (needRuntime) {
    const defensePath = path.resolve(__dirname, '..', 'runtime', 'sah-defense.js');
    const defenseCfg = config.defense || null;
    const execution = {
      enginePoolSize: config.vm.isa.enginePoolSize,
      handlerVariants: config.vm.isa.handlerVariants,
      superOps: config.vm.isa.superOps
    };
    const poly = config.shell && config.shell.loaderStub && config.shell.loaderStub.polymorphicPerBuild;
    const buildTag = poly ? '/* sah-build-' + crypto.randomBytes(8).toString('hex') + ' */\n' : '';
    runtimeSrc = buildTag + fs.readFileSync(blake3Path, 'utf8') + '\n' +
      fs.readFileSync(defensePath, 'utf8') + '\n' +
      'var __SAH_DEFENSE_CONFIG__ = ' + JSON.stringify(defenseCfg) + ';\n' +
      'var __SAH_EXECUTION_OPTIONS__ = ' + JSON.stringify(execution) + ';\n' +
      fs.readFileSync(runtimePath, 'utf8');
    const needsMini = definitions.some((d) => d.nested);
    let miniLine = '';
    if (needsMini) {
      const { buildMiniVmDefinition } = require('../compiler');
      const miniMeta = buildMiniVmDefinition(nextId, {
        opcodeRandomization: config.vm.isa ? config.vm.isa.opcodeRandomization : true,
        handlerVariants: config.vm.isa ? config.vm.isa.handlerVariants : 1
      });
      nextId = miniMeta.id + 1;
      definitions.push(miniMeta);
      miniLine = `\n__sah.setMiniId(${miniMeta.id});`;
    }
    const registrySrc = definitions.map((d) => `__sah.define(${d.id}, ${JSON.stringify(d)});`).join('\n') + miniLine;
    runtimeSrc += '\n' + registrySrc + '\n';
    summary.generated.push('sah-runtime.js');
    fs.writeFileSync(path.join(output, 'sah-runtime.js'), runtimeSrc, 'utf8');
  }

  // guard runtime with embedded detector settings + protocol header + auto-init
  if (guardEnabled) {
    const guardSrc = fs.readFileSync(path.resolve(__dirname, '..', 'runtime', 'sah-guard.js'), 'utf8');
    const dm = detectorConfigMaps(config);
    const headerName = (config.protocol && config.protocol.attest && config.protocol.attest.header) || 'X-SA-Attest';
    const fp = config.protocol.fingerprintHeader;
    const fpHeader = fp.enabled ? fp.name || 'X-SA-Fp' : false;
    const antiLLM = (config.defense && config.defense.virtualDebug && config.defense.virtualDebug.antiLLM) || {};
    const autoInit = `\n;(function(){if(typeof window==='undefined'||!window.__sahGuard)return;window.__SAH_GUARD__=window.__sahGuard.createClient(window,{enabledMap:${JSON.stringify(dm.enabledMap)},weights:${JSON.stringify(dm.weights)},headerName:${JSON.stringify(headerName)},fingerprintHeader:${JSON.stringify(fpHeader)},requireRuntimeProof:${antiLLM.enabled !== false},defenseConfig:${JSON.stringify(config.defense || null)}});window.__sahGuard.startSampling(window);window.__SAH_GUARD__.attach(window.fetch);})();`;
    summary.generated.push('sah-guard.js');
    fs.writeFileSync(path.join(output, 'sah-guard.js'), guardSrc + autoInit, 'utf8');
  }

  // HTML finalization
  for (const job of htmlJobs) {
    let html = fs.readFileSync(job.srcPath, 'utf8');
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

  checkWarnings(options.strict, summary.warnings);
  const integrity = config.shell.enabled && config.shell.integrity.enabled;
  for (const name of summary.generated) staged.add(name);
  const files = [...plan.entries.map(entry => entry.path), ...summary.generated];
  for (const name of files.sort()) {
    const file = path.join(staged.has(name) ? output : input, name);
    summary.outputBytes += fs.statSync(file).size;
    if (integrity) summary.manifest[name] = hashFile(file);
  }
  if (integrity) {
    const name = 'sah-manifest.json';
    const text = JSON.stringify(summary.manifest, null, 2);
    summary.outputBytes += Buffer.byteLength(text);
    fs.writeFileSync(path.join(output, name), text, 'utf8');
    summary.generated.push(name);
    staged.add(name);
  }
  if (options.maxBytes !== undefined && summary.outputBytes > options.maxBytes) {
    throw new Error('Build exceeds maxBytes: ' + summary.outputBytes + ' > ' + options.maxBytes);
  }
  return { summary, staged };
}

module.exports = { pack, planBuild, verifyManifest, injectTags };
