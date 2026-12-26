#!/usr/bin/env node
'use strict';

const path = require('node:path');
const { parseArgs } = require('node:util');
const { version } = require('../package.json');
const { readProject, initProject } = require('../src/config/project');
const { resolveProjectConfig, optionScopes, inactiveOptions } = require('../src/config/resolve');
const { schema } = require('../src/config/validate');

const usage = `Sahanaz WebVM ${version}
Usage: sah-pack <command> [--config file]
  init                         Create a project configuration without overwriting it
  schema [--locale ZH_CN|TW_ZH|Eng]  Print JSON Schema for editors
  validate [--json] [--strict]            Check project settings and preset
  plan [--strength name] [--json] [--strict]   Preview settings and their scope
  build [--strength name] [--json] [--strict] [--dry-run | --max-bytes N]
                               Preview files or pack them with an optional size limit
  verify [--dir path] [--strict] [--json]
                               Compare output files to sah-manifest.json
  --strict                     Fail on configuration/build warnings or extra files during verification
  --fail-on-fallback           Stop a real build on syntax, dynamic scope or AST fallback
  ui [--port 7331]             Edit settings on 127.0.0.1
  --version                    Show package version`;

function verify(directory, values) {
  if (!directory.trim()) throw new Error('Expected a directory after --dir');
  const output = path.resolve(directory);
  const report = require('../src/packer').verifyManifest(output, { strict: values.strict });
  if (!report.ok) process.exitCode = 1;
  if (values.json) return console.log(JSON.stringify({ output, ...report }, null, 2));
  console.log((report.ok ? 'OK' : 'FAILED') + ' · checked ' + report.checked + ' files in ' + output);
  for (const key of ['missing', 'changed', 'extra']) {
    for (const name of report[key]) console.log('  ' + key + ': ' + name);
  }
}

function main(args) {
  const [cmd, ...rest] = args;
  if (!cmd || cmd === 'help' || args.includes('--help') || args.includes('-h')) return console.log(usage);
  if (cmd === '--version' || cmd === '-v') return console.log(version);
  if (cmd === 'schema') {
    const { values } = parseArgs({ args: rest, options: { locale: { type: 'string' } } });
    return console.log(JSON.stringify(require('../src/config/editor-schema').editorSchema(values.locale), null, 2));
  }
  if (!['init', 'validate', 'plan', 'build', 'verify', 'ui'].includes(cmd)) throw new Error('Unknown command: ' + cmd);
  const options = { config: { type: 'string', short: 'c' } };
  if (cmd === 'ui') options.port = { type: 'string' };
  if (['validate', 'plan', 'build', 'verify'].includes(cmd)) options.json = { type: 'boolean' };
  if (['plan', 'build'].includes(cmd)) options.strength = { type: 'string' };
  if (['validate', 'plan', 'build', 'verify'].includes(cmd)) options.strict = { type: 'boolean' };
  if (cmd === 'build') {
    options['fail-on-fallback'] = { type: 'boolean' };
    options['dry-run'] = { type: 'boolean' };
    options['max-bytes'] = { type: 'string' };
  }
  if (cmd === 'verify') options.dir = { type: 'string' };
  const { values } = parseArgs({ args: rest, options });
  if (values.dir !== undefined) {
    if (values.config !== undefined) throw new Error('Choose either --dir or --config');
    return verify(values.dir, values);
  }
  if (values['dry-run'] && values['fail-on-fallback']) throw new Error('--fail-on-fallback requires a real build');
  const limit = values['max-bytes'];
  if (limit !== undefined) {
    if (values['dry-run']) throw new Error('--max-bytes requires a real build, remove --dry-run');
    if (!/^\d+$/.test(limit) || !Number.isSafeInteger(Number(limit))) {
      throw new Error('Expected a non-negative integer after --max-bytes');
    }
  }
  const file = path.resolve(values.config ?? 'sah.config.json');
  if (cmd === 'init') return console.log((initProject(file) ? 'created: ' : 'exists: ') + file);
  if (cmd === 'ui') {
    const port = values.port ?? '7331';
    if (!/^\d+$/.test(port) || Number(port) > 65535) throw new Error('Expected --port 0..65535');
    const server = require('../src/panel/server').createPanel(file);
    server.on('error', reportError);
    return server.listen(Number(port), '127.0.0.1', () => {
      console.log(`Sahanaz WebVM panel: http://127.0.0.1:${server.address().port}  (config: ${file})`);
    });
  }
  const { cfg, revision } = readProject(file, values.config === undefined);
  const { resolved, diagnostics } = resolveProjectConfig(cfg, { strength: values.strength });
  const warnings = diagnostics.map(d => '  warning: ' + d.message);
  const ok = !(values.strict && diagnostics.length);
  if (!ok && (cmd === 'plan' || cmd === 'validate')) process.exitCode = 1;
  const source = revision === 'new' ? 'defaults' : file;
  const print = (data, message) => console.log(values.json ? JSON.stringify(data, null, 2) : message);
  const count = schema.options.length;
  if (cmd === 'validate') {
    const scopes = optionScopes();
    const current = count - scopes.legacy.length;
    return print({ ok, source, count, current, diagnostics }, [
      `${ok ? 'OK' : 'FAILED'}: ${current} current fields, ${scopes.legacy.length} legacy (${source})`, ...warnings
    ].join('\n'));
  }
  const input = path.resolve(path.dirname(file), resolved.input);
  const output = path.resolve(path.dirname(file), resolved.output);
  if (cmd === 'verify') return verify(output, values);
  const { strength } = resolved;
  const plan = { source, input, output, strength };
  const header = `Sahanaz WebVM ${version} · ${cmd} (${strength})\n  config: ${source}\n  input:  ${input}\n  output: ${output}`;
  if (cmd === 'plan') {
    const inactive = inactiveOptions(resolved);
    const ast = ['stringArray', 'identifierRenaming', 'controlFlowFlattening', 'deadCode'].filter(k => resolved.ast[k].enabled);
    return print({ ...plan, resolved, ok, diagnostics, inactive, scopes: optionScopes() }, [
      header, '  project metadata: ' + resolved.target.framework + '/' + resolved.target.mode,
      '  VM: ' + (resolved.vm.enabled ? 'on' : 'off') + ', requested selection=' + resolved.vm.coverage,
      '  AST: ' + (ast.join(', ') || 'off'), '  detectors: ' + resolved.detectors.mode,
      '  manifest: ' + (resolved.shell.enabled && resolved.shell.integrity.enabled ? 'on' : 'off'),
      '  inactive conditional settings: ' + Object.keys(inactive).length + ' (see --json)',
      '  actual function coverage is reported after build', ...warnings
    ].join('\n'));
  }
  const { planBuild, pack } = require('../src/packer');
  const opts = { input, output, config: { ...cfg, strength }, strict: values.strict };
  if (values['dry-run']) {
    const preview = planBuild(opts);
    const ok = !(values.strict && preview.warnings.length);
    if (!ok) process.exitCode = 1;
    return print({ ...plan, ...preview, ok, dryRun: true }, [
      header, '  dry run: ' + preview.files + ' files, ' + preview.inputBytes + ' input bytes',
      ...preview.entries.map(entry => '  ' + entry.action + ' ' + entry.path + ' (' + entry.bytes + ' bytes)'),
      ...preview.generated.map(name => '  generate ' + name),
      ...preview.warnings.map(w => '  warning: ' + w)
    ].join('\n'));
  }
  opts.failOnFallback = values['fail-on-fallback'];
  if (limit !== undefined) opts.maxBytes = Number(limit);
  const summary = pack(opts);
  const c = summary.coverage;
  print({ ...plan, ...summary, ok: true }, [
    header, `  files: ${summary.files} (${summary.transformed} VM-transformed)`,
    '  bytes: ' + summary.inputBytes + ' in, ' + summary.outputBytes + ' out (' + summary.durationMs + ' ms)',
    '  virtualized: ' + summary.virtualized, '  generated: ' + (summary.generated.join(', ') || 'none'),
    `  functions: ${c.total} inspected, ${c.nested} nested, ${c.single} single, ${c.fallback} native, ${c.skipped} skipped`,
    ...c.dynamicScopeFiles.map(file => '  dynamic scope, unchanged: ' + file),
    ...c.functions.filter(fn => fn.status === 'fallback').map(fn => `  ${fn.file}:${fn.line}:${fn.column} ${fn.name} (${fn.reason})`),
    ...summary.warnings.map(w => '  warning: ' + w)
  ].join('\n'));
}

function reportError(error) {
  const message = error.message || String(error);
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ ok: false, errors: error.errors || [message], coverage: error.coverage }));
  } else console.error('sah-pack: ' + (error.errors || [message]).join('\n'));
  process.exitCode = 1;
}
try { main(process.argv.slice(2)); } catch (error) { reportError(error); }
