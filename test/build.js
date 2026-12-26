'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pack, planBuild, injectTags, verifyManifest } = require('..');
const cli = require.resolve('../bin/sah-pack');
const config = { strength: 'off', overrides: { 'shell.enabled': true, 'shell.integrity.enabled': true } };

function project(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm 项目 '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = path.join(root, 'dist');
  const output = path.join(root, 'dist-protected');
  fs.mkdirSync(input);
  function write(name, data) {
    const dest = path.join(root, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
  }
  function run(expected, ...args) {
    const cmd = spawnSync(process.execPath, [cli, ...args, '--json'], { cwd: root, encoding: 'utf8' });
    assert.equal(cmd.status, expected, cmd.stdout + cmd.stderr);
    return JSON.parse(cmd.stdout);
  }
  function clean() {
    assert.deepEqual(fs.readdirSync(root).filter(name => name.startsWith('.webvm-')), []);
  }
  return { root, input, output, opts: { input, output, config }, run, write, clean };
}

test('file preview reads sizes and classifies inputs without writing or compiling', t => {
  const { input, output, opts, run, write, clean } = project(t);
  write('dist/index.html', '页面');
  write('dist/js/x.js', 'const = ;');
  write('dist/assets/image.bin', Buffer.from([0, 255]));
  const plan = run(0, 'build', '--dry-run');
  assert.equal(plan.dryRun, true);
  assert.equal(plan.inputBytes, 17);
  assert.deepEqual(plan.entries.map(e => [e.path, e.action]), [
    ['assets/image.bin', 'copy'], ['index.html', 'html'], ['js/x.js', 'javascript']
  ]);
  assert.deepEqual(planBuild({ ...opts, output: input }).entries.map(e => e.action), ['keep', 'keep', 'keep']);
  assert.deepEqual(planBuild(opts).generated, ['sah-manifest.json']);
  assert.equal(fs.existsSync(output), false);
  clean();
});

test('failed JS handling leaves existing files and new output parents untouched', t => {
  const { root, opts, write, clean } = project(t);
  write('dist/a.css', 'new');
  write('dist/z.js', 'const = ;');
  write('dist-protected/a.css', 'original');
  const options = { ...opts, config: { strength: 'standard' } };
  assert.throws(() => pack(options), /z\.js/);
  assert.equal(fs.readFileSync(path.join(opts.output, 'a.css'), 'utf8'), 'original');
  assert.deepEqual(fs.readdirSync(opts.output), ['a.css']);
  assert.throws(() => pack({ ...options, output: path.join(root, 'site/a/next') }), /z\.js/);
  assert.equal(fs.existsSync(path.join(root, 'site')), false);
  clean();
});

test('a failed in-place build preserves all input bytes', t => {
  const { input, opts, write, clean } = project(t);
  const first = 'let value = 7;\r\n';
  write('dist/a.js', first);
  write('dist/z.js', 'const = ;');
  assert.throws(() => pack({ ...opts, output: input, config: { strength: 'standard' } }), /z\.js/);
  assert.equal(fs.readFileSync(path.join(input, 'a.js'), 'utf8'), first);
  assert.deepEqual(fs.readdirSync(input).sort(), ['a.js', 'z.js']);
  clean();
});

test('publish restores backups and removes only its own new files and folders after rename failure', t => {
  const { output, opts, write, clean } = project(t);
  write('dist/a.css', 'new');
  write('dist/sub/img.bin', 'new image');
  write('dist-protected/a.css', 'old');
  write('dist-protected/sah-manifest.json', 'old manifest');
  write('dist-protected/extra.txt', 'keep');
  const rename = fs.renameSync;
  let attempted = false;
  try {
    fs.renameSync = (source, target) => {
      if (source.endsWith(path.join('next', 'sah-manifest.json'))) {
        attempted = true;
        assert.equal(fs.readFileSync(path.join(output, 'a.css'), 'utf8'), 'new');
        assert.ok(fs.existsSync(path.join(output, 'sub/img.bin')));
        throw new Error('simulated busy destination');
      }
      return rename(source, target);
    };
    assert.throws(() => pack(opts), /simulated busy destination/);
  } finally {
    fs.renameSync = rename;
  }
  assert.equal(attempted, true);
  assert.deepEqual(fs.readdirSync(output).sort(), ['a.css', 'extra.txt', 'sah-manifest.json']);
  assert.equal(fs.readFileSync(path.join(output, 'a.css'), 'utf8'), 'old');
  assert.equal(fs.readFileSync(path.join(output, 'sah-manifest.json'), 'utf8'), 'old manifest');
  assert.equal(fs.readFileSync(path.join(output, 'extra.txt'), 'utf8'), 'keep');
  clean();
});

test('strict mode reports stale output in a dry run and aborts before overwriting it', t => {
  const { output, run, write, clean } = project(t);
  write('dist/a.css', 'new');
  write('dist-protected/a.css', 'old');
  write('dist-protected/other', 'keep');
  const preview = run(1, 'build', '--strict', '--dry-run');
  assert.equal(preview.ok, false);
  assert.match(preview.warnings[0], /other/);
  assert.match(run(1, 'build', '--strict').errors[0], /other/);
  assert.equal(fs.readFileSync(path.join(output, 'a.css'), 'utf8'), 'old');
  clean();
});

test('size budget counts actual file bytes and UTF-8 manifest, excluding stale files', t => {
  const { output, opts, run, write, clean } = project(t);
  write('sah.config.json', JSON.stringify(config));
  write('dist/静态.css', '中文');
  const first = pack(opts);
  assert.equal(first.inputBytes, 6);
  assert.ok(first.durationMs >= 0);
  assert.equal(first.inPlace, false);
  assert.equal(first.outputBytes, 6 + fs.statSync(path.join(output, 'sah-manifest.json')).size);
  write('dist-protected/other', 'keep');
  assert.equal(run(0, 'build', '--max-bytes', String(first.outputBytes)).outputBytes, first.outputBytes);
  write('dist/静态.css', '改动');
  const failed = run(1, 'build', '--max-bytes', String(first.outputBytes - 1));
  assert.match(failed.errors[0], /maxBytes/);
  assert.equal(fs.readFileSync(path.join(output, '静态.css'), 'utf8'), '中文');
  assert.equal(verifyManifest(output).ok, true);
  clean();
});

test('invalid options and incompatible file or directory types fail early', t => {
  const { opts, run, write, clean } = project(t);
  for (const arg of ['1.5', '-1', '1e9', '9007199254740992']) {
    assert.equal(run(1, 'build', '--max-bytes=' + arg).ok, false);
  }
  assert.equal(run(1, 'build', '--dry-run', '--max-bytes', '1').ok, false);
  assert.throws(() => pack({ ...opts, strict: 1 }), /strict/);
  assert.throws(() => pack({ ...opts, maxBytes: NaN }), /maxBytes/);
  write('dist/file', 'new');
  write('dist-protected/file/a', 'old');
  assert.throws(() => pack(opts), /replace a directory/);
  assert.throws(() => planBuild({ input: opts.output, output: opts.input }), /replace a file/);
  clean();
});

test('empty and zero-byte projects support zero budgets, including in-place mode', t => {
  const { opts, input, output, write, clean } = project(t);
  const options = { ...opts, maxBytes: 0, config: { strength: 'off' } };
  assert.equal(pack(options).files, 0);
  assert.deepEqual(fs.readdirSync(output), []);
  write('dist/empty', '');
  const result = pack({ ...options, output: input });
  assert.equal(result.outputBytes, 0);
  assert.equal(result.inPlace, true);
  clean();
});

test('verify reads a configured output, reports all differences and supports a standalone directory', t => {
  const { opts, run, write } = project(t);
  write('dist/alpha', 'A');
  write('dist/bravo', 'B');
  pack(opts);
  write('settings/test.json', '{"output":"../dist-protected"}');
  assert.equal(run(0, 'verify', '--config', 'settings/test.json').checked, 2);
  write('dist-protected/new', 'extra');
  assert.deepEqual(run(0, 'verify').extra, ['new']);
  assert.equal(run(1, 'verify', '--strict').ok, false);
  write('sah.config.json', '{');
  fs.unlinkSync(path.join(opts.output, 'alpha'));
  write('dist-protected/bravo', 'changed');
  assert.deepEqual(run(1, 'verify', '--dir', 'dist-protected'), {
    output: opts.output, ok: false, checked: 1, missing: ['alpha'], changed: ['bravo'], extra: ['new']
  });
  assert.match(run(1, 'verify', '--dir', 'dist', '-c', 'settings/test.json').errors[0], /either/);
  assert.match(run(1, 'verify', '--dir', 'dist').errors[0], /sah-manifest/);
});

test('insertion respects BOM, doctype, comments, quoted attributes and leading metadata', () => {
  const tag = '<script src="app.js"></script>';
  const prefix = '\uFEFF<!Doctype html>\r\n<!-- <head>' + tag + ' --><HTML><HEAD data-n="3>1"><meta charset="utf-8">';
  const suffix = '<title>页面</title></HEAD><body>ok</body></HTML>';
  const output = injectTags(prefix + suffix, tag);
  assert.equal(output, prefix + '\n' + tag + suffix);
  assert.equal(injectTags(output, tag), output);
});

test('insertion ignores inert scripts and raw text, and adds only missing script tags', () => {
  const a = '<script src="a.js"></script>';
  const b = '<script src="b.js"></script>';
  const html = '<!doctype html><head><template>' + a + '</template><script>let s="<body>"</script>' +
    '<script defer src="./b.js"></script></head>';
  const output = injectTags(html, a + b);
  assert.equal(output, html.replace('<head>', '<head>\n' + a));
  assert.equal(injectTags(output, a + b), output);
  assert.equal(injectTags('<!doctype html><p>ok', a), '<!doctype html>\n' + a + '<p>ok');
  assert.equal(injectTags('<!doctype html>', a), '<!doctype html>\n' + a);
});

test('inline script insertion is idempotent, including mixed line endings', () => {
  const tag = '<script>window.sample=1;\r\n</script>';
  const first = injectTags('<!doctype html><body lang="en"></body>', tag);
  assert.equal(injectTags(first, tag), first);
});

test('a file changed by another editor during rendering is preserved', t => {
  const { opts, output, write, clean } = project(t);
  const { prepareBuild } = require('../src/packer/plan');
  const { publishBuild } = require('../src/packer/publish');
  write('dist/a', 'input');
  write('dist-protected/a', 'before');
  assert.throws(() => publishBuild(prepareBuild(opts), stage => {
    fs.writeFileSync(path.join(stage, 'a'), 'input');
    write('dist-protected/a', 'independent change');
    return { summary: { warnings: [] }, staged: ['a'] };
  }), /Output changed/);
  assert.equal(fs.readFileSync(path.join(output, 'a'), 'utf8'), 'independent change');
  clean();
});

test('strict mode rejects late warnings and leaves the previous site intact', t => {
  const { opts, output, write, clean } = project(t);
  write('dist/bad.js', 'const = ;');
  write('dist-protected/bad.js', 'before');
  const options = { ...opts, config: { strength: 'off', overrides: { 'ast.stringArray.enabled': true } } };
  assert.throws(() => pack({ ...options, strict: true }), /AST transformation skipped: bad.js/);
  assert.equal(fs.readFileSync(path.join(output, 'bad.js'), 'utf8'), 'before');
  assert.match(pack(options).warnings[0], /bad\.js/);
  clean();
});

test('a second failure during rollback leaves the previous version available for recovery', t => {
  const { root, opts, write } = project(t);
  write('dist/page', 'next');
  write('dist-protected/page', 'old');
  const rename = fs.renameSync;
  let recovery;
  try {
    fs.renameSync = (source, target) => {
      if (source.endsWith(path.join('next', 'page')) || source.endsWith(path.join('previous', 'page'))) {
        throw new Error('simulated locked file');
      }
      return rename(source, target);
    };
    assert.throws(() => pack(opts), error => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.errors.length, 2);
      const folder = fs.readdirSync(root).find(name => name.startsWith('.webvm-'));
      recovery = path.join(root, folder);
      return error.message.includes(recovery);
    });
  } finally {
    fs.renameSync = rename;
  }
  assert.equal(fs.readFileSync(path.join(recovery, 'previous/page'), 'utf8'), 'old');
});

test('nested .htm and mixed-case HTML entries keep correct relative paths before base tags', t => {
  const { opts, output, write } = project(t);
  const pages = ['index.htm', 'pages/a.HTM', 'pages/deep/入口.HtMl', 'pages/b.HTML'];
  const html = '<!doctype html><head><meta charset=utf-8><base href="/app/"></head><body></body>';
  for (const page of pages) write('dist/' + page, html);
  const options = { ...opts, config: { strength: 'standard' } };
  assert.ok(planBuild(options).entries.every(e => e.action === 'html'));
  pack(options);
  for (const page of pages) {
    const result = fs.readFileSync(path.join(output, page), 'utf8');
    const src = result.match(/<script src="([^"]+)"/)[1];
    assert.equal(new URL(src, 'https://example.test/app/' + page).pathname, '/app/sah-runtime.js');
    assert.ok(result.indexOf('<script') < result.indexOf('<base'));
    assert.ok(result.indexOf('<meta') < result.indexOf('<script'));
  }
});

test('HTML script deduplication respects types and normalized paths without dropping queries', () => {
  const classic = '<script src="lib.js"></script>';
  const mod = '<script type="module" src="lib.js"></script>';
  const map = '<script type="importmap">{"imports":{}}</script>';
  const data = '<script type="application/json" src="lib.js"></script>';
  const head = '<head>' + map + data + '</head>';
  const first = injectTags(head, mod);
  assert.ok(first.indexOf(mod) > first.indexOf(map));
  assert.equal(injectTags(first, mod), first);
  const both = injectTags(first, classic);
  assert.ok(both.includes(classic) && both.includes(mod) && both.includes(data));
  const existing = '<script defer type="text/javascript" src=" ./unused/../lib.js "></script>';
  assert.equal(injectTags(existing, classic), existing);
  assert.ok(injectTags('<script src="lib.js?v=2"></script>', classic).includes(classic));
  assert.ok(injectTags('<script type="text/template">hello</script>', '<script>hello</script>').includes('<script>hello</script>'));
});

test('script selection preserves unselected scripts, even if their syntax is unknown', t => {
  const { opts, input, output, write } = project(t);
  const target = { includeScripts: ['src\\**\\*.js', 'modules/*.mjs'], excludeScripts: ['src/**/vendor*.js'] };
  const options = { ...opts, config: { target }, strict: true };
  const source = 'export function add(a,b) {return a+b}';
  write('dist/src/主.js', source);
  write('dist/modules/test.mjs', source);
  const untouched = ['src/vendor.js', 'src/a/vendor.min.js', 'other/app.js', 'other/esm.mjs'];
  for (const file of untouched) write('dist/' + file, Buffer.from([13, 10, 0, 255, 64, 47]));
  const plan = planBuild(options);
  assert.deepEqual(plan.entries.filter(e => e.action === 'javascript').map(e => e.path), ['modules/test.mjs', 'src/主.js']);
  assert.deepEqual([...plan.preservedScripts].sort(), untouched.sort());
  const summary = pack(options);
  assert.deepEqual(summary.preservedScripts, plan.preservedScripts);
  assert.equal(summary.transformed, 2);
  for (const file of untouched) {
    assert.deepEqual(fs.readFileSync(path.join(output, file)), fs.readFileSync(path.join(input, file)));
  }
  assert.equal(verifyManifest(output, { strict: true }).ok, true);
});

test('default .mjs stays native and an unmatched explicit selection fails a strict build', t => {
  const { opts, output, write, run } = project(t);
  write('dist/app.mjs', 'export const value = 2;');
  const plan = planBuild({ ...opts, config: {} });
  assert.equal(plan.entries[0].action, 'copy');
  write('sah.config.json', JSON.stringify({ target: { includeScripts: ['missing/**'] } }));
  assert.match(run(1, 'build', '--dry-run', '--strict').warnings[0], /No JavaScript/);
  assert.match(run(1, 'build', '--strict').errors[0], /includeScripts/);
  assert.ok(!fs.existsSync(output));
  for (const pattern of ['', '   ', '../a', 'a/../b', 'C:\\data', '!assets', '/absolute']) {
    assert.throws(() => planBuild({ ...opts, config: { target: { includeScripts: [pattern] } } }), /includeScripts/);
  }
});

test('a stale manifest cannot silently validate an earlier build after switching it off', t => {
  const { opts, output, write, clean } = project(t);
  pack(opts);
  write('dist/new.js', '1');
  assert.throws(() => pack({ ...opts, config: { strength: 'off' } }), /Stale sah-manifest/);
  assert.deepEqual(fs.readdirSync(output), ['sah-manifest.json']);
  assert.equal(verifyManifest(output, { strict: true }).ok, true);
  clean();
});

test('publishing over two existing hard links installs independent files', t => {
  const { opts, output, write, clean } = project(t);
  write('dist/a', 'A');
  write('dist/b', 'B');
  write('dist-protected/a', 'original');
  fs.linkSync(path.join(output, 'a'), path.join(output, 'b'));
  pack(opts);
  assert.equal(fs.readFileSync(path.join(output, 'a'), 'utf8'), 'A');
  assert.equal(fs.readFileSync(path.join(output, 'b'), 'utf8'), 'B');
  assert.equal(verifyManifest(output, { strict: true }).ok, true);
  clean();
});
