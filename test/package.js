'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { version } = require('../package.json');

test('npm distribution contains the CLI and every required module and panel asset', () => {
  const npm = process.env.npm_execpath;
  const args = ['pack', '--dry-run', '--ignore-scripts', '--json'];
  const result = execFileSync(npm ? process.execPath : 'npm', npm ? [npm, ...args] : args,
    { cwd: path.resolve(__dirname, '..'), encoding: 'utf8' });
  const [pkg] = JSON.parse(result);
  assert.equal(pkg.version, version);
  const files = new Set(pkg.files.map(f => f.path));
  for (const file of ['bin/sah-pack.js', 'src/config/resolve.js', 'src/config/project.js', 'src/config/validate.js',
    'src/packer/index.js', 'src/packer/index.d.ts', 'src/packer/plan.js', 'src/packer/verify.js',
    'src/packer/publish.js', 'src/packer/html.js', 'src/config/editor-schema.js', 'src/compiler/index.js', 'src/plugins/build.js', 'src/plugins/vite.js', 'src/plugins/webpack.js',
    'src/runtime/sah-runtime.js', 'src/server/attest.js', 'src/server/request-context.js',
    'src/panel/server.js', 'src/panel/panel.js', 'src/panel/index.html',
    'src/panel/panel.css', 'root/sahanaz1337/sah.config.full.json']) assert.ok(files.has(file), file);
  assert.equal(files.has('sah.config.json'), false);
  assert.equal([...files].some(f => f.startsWith('integration/')), false);
});
