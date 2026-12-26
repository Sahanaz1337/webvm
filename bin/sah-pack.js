#!/usr/bin/env node
'use strict';

const path = require('node:path');
const { parseArgs } = require('node:util');
const { version } = require('../package.json');
const { readProject, initProject } = require('../src/config/project');
const { resolveConfigObject } = require('../src/config/resolve');
const { schema } = require('../src/config/validate');

const usage = `Sahanaz WebVM ${version}
Usage: sah-pack <command> [--config file]
  init                         Create a project configuration without overwriting it
  validate [--json]            Check project settings and preset
  plan [--strength name] [--json]   Preview paths and effective settings
  build [--strength name] [--json]  Pack a front-end build directory
  ui [--port 7331]             Edit settings on 127.0.0.1
  --version                    Show package version`;

function main(args) {
  const [cmd, ...rest] = args;
  if (!cmd || cmd === 'help' || args.includes('--help') || args.includes('-h')) return console.log(usage);
  if (cmd === '--version' || cmd === '-v') return console.log(version);
  if (!['init', 'validate', 'plan', 'build', 'ui'].includes(cmd)) throw new Error('Unknown command: ' + cmd);
  const options = { config: { type: 'string', short: 'c' } };
  if (cmd === 'ui') options.port = { type: 'string' };
  if (['validate', 'plan', 'build'].includes(cmd)) options.json = { type: 'boolean' };
  if (['plan', 'build'].includes(cmd)) options.strength = { type: 'string' };
  const { values } = parseArgs({ args: rest, options });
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
  const resolved = resolveConfigObject(cfg, { strength: values.strength });
  const source = revision === 'new' ? 'defaults' : file;
  const print = (data, message) => console.log(values.json ? JSON.stringify(data, null, 2) : message);
  const count = schema.options.length;
  if (cmd === 'validate') {
    return print({ ok: true, source, count }, `OK: ${count} options valid (${source})`);
  }
  const input = path.resolve(path.dirname(file), resolved.input);
  const output = path.resolve(path.dirname(file), resolved.output);
  const { strength } = resolved;
  const plan = { source, input, output, strength };
  const header = `Sahanaz WebVM ${version} · ${cmd} (${strength})\n  config: ${source}\n  input:  ${input}\n  output: ${output}`;
  if (cmd === 'plan') {
    const ast = Object.keys(resolved.ast).filter(k => resolved.ast[k].enabled);
    return print({ ...plan, resolved }, [
      header, '  target: ' + resolved.target.framework + '/' + resolved.target.mode,
      '  VM: ' + (resolved.vm.enabled ? 'on' : 'off') + ', coverage=' + resolved.vm.coverage,
      '  AST: ' + (ast.join(', ') || 'off'), '  detectors: ' + resolved.detectors.mode,
      '  manifest: ' + (resolved.shell.enabled && resolved.shell.integrity.enabled ? 'on' : 'off')
    ].join('\n'));
  }
  const summary = require('../src/packer').pack({ input, output, config: { ...cfg, strength } });
  print({ ...plan, ...summary }, [
    header, `  files: ${summary.files} (${summary.transformed} transformed)`,
    '  virtualized: ' + summary.virtualized, '  generated: ' + (summary.generated.join(', ') || 'none'),
    ...summary.warnings.map(w => '  warning: ' + w)
  ].join('\n'));
}

function reportError(error) {
  const message = error.message || String(error);
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ ok: false, errors: error.errors || [message] }));
  } else console.error('sah-pack: ' + message);
  process.exitCode = 1;
}
try { main(process.argv.slice(2)); } catch (error) { reportError(error); }
