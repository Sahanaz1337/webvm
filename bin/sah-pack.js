#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const { pack } = require('../src/packer');

const ROOT = path.resolve(__dirname, '..');
const CFG_DIR = path.join(ROOT, 'root', 'sahanaz1337');
const FULL_PATH = path.join(CFG_DIR, 'sah.config.full.json');
const SCHEMA_PATH = path.join(CFG_DIR, 'sah.config.schema.json');
const PROFILES_PATH = path.join(CFG_DIR, 'sah.profiles.json');
const I18N_DIR = path.join(CFG_DIR, 'i18n');

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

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

function getPath(obj, dotted) {
  let cur = obj;
  for (const k of dotted.split('.')) {
    if (!isObj(cur) || !(k in cur)) return undefined;
    cur = cur[k];
  }
  return cur;
}

function clone(v) { return JSON.parse(JSON.stringify(v)); }

function configPathFromArgs(args) {
  const i = args.indexOf('--config');
  if (i !== -1 && args[i + 1]) return path.resolve(args[i + 1]);
  const local = path.resolve(process.cwd(), 'sah.config.json');
  return fs.existsSync(local) ? local : FULL_PATH;
}

function resolveConfig(cfgPath, strengthOverride) {
  const full = readJson(FULL_PATH);
  const user = fs.existsSync(cfgPath) ? readJson(cfgPath) : full;
  const profiles = readJson(PROFILES_PATH).presets;
  const schema = readJson(SCHEMA_PATH);
  const strength = strengthOverride || user.strength || 'standard';
  const preset = profiles[strength] || {};
  const resolved = clone(full);
  for (const [k, v] of Object.entries(preset)) setPath(resolved, k, v);
  const fullFlat = flatten(full);
  const userFlat = flatten(user);
  for (const o of schema.options) {
    const p = o.path;
    if (p === 'strength' || p === 'locale' || p === 'version' || p === 'overrides') continue;
    if (p in userFlat && JSON.stringify(userFlat[p]) !== JSON.stringify(fullFlat[p])) {
      setPath(resolved, p, userFlat[p]);
    }
  }
  for (const [k, v] of Object.entries(user.overrides || {})) setPath(resolved, k, v);
  setPath(resolved, 'strength', strength);
  return { resolved, full, user, schema, strength };
}

function validate(cfgPath) {
  const { resolved, schema } = resolveConfig(cfgPath);
  const flat = flatten(resolved);
  const errors = [];
  for (const o of schema.options) {
    const v = flat[o.path];
    if (v === undefined) { errors.push('missing: ' + o.path); continue; }
    if (o.type === 'enum' && !o.enum.includes(v)) errors.push(`invalid enum ${o.path}=${JSON.stringify(v)} (allowed: ${o.enum.join('|')})`);
    if (o.type === 'boolean' && typeof v !== 'boolean') errors.push(`not boolean: ${o.path}`);
    if (o.type === 'number' && typeof v !== 'number') errors.push(`not number: ${o.path}`);
    if (o.type === 'integer' && !Number.isInteger(v)) errors.push(`not integer: ${o.path}`);
    if (o.type === 'string' && typeof v !== 'string') errors.push(`not string: ${o.path}`);
    if (o.type === 'array' && !Array.isArray(v)) errors.push(`not array: ${o.path}`);
  }
  return { errors, count: schema.options.length };
}

function loadI18n(locale) {
  const p = path.join(I18N_DIR, locale + '.json');
  return fs.existsSync(p) ? readJson(p) : readJson(path.join(I18N_DIR, 'ZH_CN.json'));
}

function cmdInit(args) {
  const target = configPathFromArgs(args);
  if (fs.existsSync(target)) { console.log('exists: ' + target); return 0; }
  fs.copyFileSync(FULL_PATH, target);
  console.log('created: ' + target);
  return 0;
}

function cmdValidate(args) {
  const cfgPath = configPathFromArgs(args);
  const { errors, count } = validate(cfgPath);
  if (errors.length) { console.error('INVALID (' + errors.length + '):'); errors.forEach((e) => console.error('  - ' + e)); return 1; }
  console.log(`OK: ${count} options valid (${cfgPath})`);
  return 0;
}

function cmdPlan(args) {
  const cfgPath = configPathFromArgs(args);
  const si = args.indexOf('--strength');
  const so = si !== -1 ? args[si + 1] : undefined;
  const { resolved: r } = resolveConfig(cfgPath, so);
  const detOn = Object.entries(r.detectors.items).filter(([, v]) => v.enabled).map(([k]) => k);
  console.log('Sahanaz WebVM — plan');
  console.log('  config      : ' + cfgPath);
  console.log('  strength    : ' + r.strength + '  (locale ' + r.locale + ')');
  console.log('  io          : ' + r.input + ' -> ' + r.output + '  [' + r.target.framework + '/' + r.target.mode + ']');
  console.log('  shell       : ' + (r.shell.enabled ? 'on' : 'off') + '  chunkEnc=' + r.shell.chunkEncryption.algorithm + '/' + r.shell.chunkEncryption.keyDerivation + '  integrity=' + r.shell.integrity.mode);
  console.log('  vm          : ' + (r.vm.enabled ? 'on' : 'off') + '  coverage=' + r.vm.coverage + '  threshold=' + r.vm.scoreThreshold + '  isa(rand=' + r.vm.isa.opcodeRandomization + ', pool=' + r.vm.isa.enginePoolSize + ', variants=' + r.vm.isa.handlerVariants + ', decoys=' + r.vm.isa.handlerDecoys + ')');
  console.log('  ast         : stringArray=' + r.ast.stringArray.enabled + ' cff=' + r.ast.controlFlowFlattening.enabled + ' deadCode=' + r.ast.deadCode.enabled + ' rename=' + r.ast.identifierRenaming.enabled);
  console.log('  detectors   : mode=' + r.detectors.mode + '  enabled(' + detOn.length + ')=' + detOn.join(','));
  console.log('  protocol    : token ttl=' + r.protocol.token.ttlSeconds + 's bind=' + JSON.stringify(r.protocol.token.bind) + ' pow=' + r.protocol.pow.baseDifficulty + '..' + r.protocol.pow.maxDifficulty + ' risk=' + [r.protocol.risk.low, r.protocol.risk.medium, r.protocol.risk.high, r.protocol.risk.critical].join('/'));
  console.log('  runtime     : requestBudget=' + r.runtime.requestBudget + '  beacon=' + r.runtime.beacon.enabled);
  return 0;
}

const PANEL_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sahanaz WebVM · 配置</title>
<style>
:root{color-scheme:dark}body{margin:0;background:#0b1020;color:#e6ecff;font:14px/1.5 ui-sans-serif,system-ui,"Segoe UI",sans-serif}
.wrap{max-width:920px;margin:0 auto;padding:24px}
h1{font-size:18px;margin:0 0 4px}.sub{color:#8ea0c8;font-size:12px;margin-bottom:18px}
.card{background:#121a33;border:1px solid #22305a;border-radius:12px;padding:16px;margin-bottom:16px}
.row{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.btns{display:flex;gap:8px;flex-wrap:wrap}
button.s{background:#1a2547;border:1px solid #2c3c6e;color:#cfe0ff;padding:8px 14px;border-radius:8px;cursor:pointer}
button.s.on{background:#2563eb;border-color:#60a5fa;color:#fff}
button.save{background:#16a34a;border-color:#4ade80;color:#fff;padding:8px 18px;border-radius:8px;border:1px solid;cursor:pointer}
.opt{display:grid;grid-template-columns:280px 1fr;gap:10px;align-items:center;padding:5px 0;border-bottom:1px dashed #1c2848}
.opt small{color:#7f90b8;display:block;font-size:11px;word-break:break-all}
input[type=text],input[type=number],select,textarea{background:#0d1428;border:1px solid #2a3a66;color:#e6ecff;border-radius:6px;padding:5px 8px;width:100%;box-sizing:border-box}
input[type=checkbox]{width:16px;height:16px}
details{margin-top:8px}summary{cursor:pointer;color:#93c5fd}
.sec{margin:14px 0 6px;color:#93c5fd;font-weight:600;font-size:12px;letter-spacing:.04em;text-transform:uppercase}
#msg{font-size:12px;color:#86efac;margin-left:8px}
</style></head><body><div class="wrap">
<h1>Sahanaz WebVM · 保护配置</h1><div class="sub">强度滑块 + 全量选项（全部开放，显式覆盖档位）</div>
<div class="card">
  <div class="row"><b>保护强度</b><div class="btns" id="strength"></div>
  <span style="flex:1"></span><select id="locale" style="width:auto"></select></div>
</div>
<div class="card"><div class="row"><b>高级选项（全部开放）</b><span style="flex:1"></span><button class="save" id="save">保存 sah.config.json</button><span id="msg"></span></div>
<details id="adv"><summary>展开 / 收起</summary><div id="opts"></div></details></div>
</div><script>
let S={schema:null,cfg:null,i18n:null,profiles:null};
const $=id=>document.getElementById(id);
const getP=(o,p)=>p.split('.').reduce((a,k)=>a&&a[k],o);
const setP=(o,p,v)=>{const a=p.split('.');let c=o;for(let i=0;i<a.length-1;i++){if(!c[a[i]]||typeof c[a[i]]!=='object')c[a[i]]={};c=c[a[i]]}c[a[a.length-1]]=v};
function label(p){return (S.i18n&&S.i18n.options&&S.i18n.options[p])||p}
function enumLabels(e){return (S.i18n&&S.i18n.enums&&S.i18n.enums[e])||{}}
function renderStrength(){
  const box=$('strength');box.innerHTML='';
  const vals=['off','basic','standard','strong','max'];const em=enumLabels('strength');
  vals.forEach(v=>{const b=document.createElement('button');b.className='s'+(S.cfg.strength===v?' on':'');b.textContent=em[v]||v;b.onclick=()=>{S.cfg.strength=v;renderStrength();renderOpts()};box.appendChild(b)})
}
function renderLocale(){
  const sel=$('locale');sel.innerHTML='';const em=enumLabels('locale');
  ['ZH_CN','TW_ZH','Eng'].forEach(v=>{const o=document.createElement('option');o.value=v;o.textContent=em[v]||v;if(S.cfg.locale===v)o.selected=true;sel.appendChild(o)});
  sel.onchange=async()=>{S.cfg.locale=sel.value;const r=await fetch('/api/i18n?locale='+encodeURIComponent(sel.value));S.i18n=await r.json();renderStrength();renderOpts()};
}
function renderOpts(){
  const box=$('opts');box.innerHTML='';let lastSec='';
  S.schema.options.forEach(o=>{
    if(o.path==='locale'||o.path==='version')return;
    const sec=o.path.split('.')[0];
    if(sec!==lastSec){lastSec=sec;const h=document.createElement('div');h.className='sec';h.textContent=label(sec)||sec;box.appendChild(h)}
    const row=document.createElement('div');row.className='opt';
    const lab=document.createElement('div');lab.innerHTML='<span>'+label(o.path)+'</span><small>'+o.path+'</small>';
    const v=getP(S.cfg,o.path);let inp;
    if(o.type==='boolean'){inp=document.createElement('input');inp.type='checkbox';inp.checked=!!v;inp.onchange=()=>setP(S.cfg,o.path,inp.checked)}
    else if(o.type==='enum'){inp=document.createElement('select');const em=enumLabels(o.path)||enumLabels(sec);o.enum.forEach(x=>{const op=document.createElement('option');op.value=x;op.textContent=(em&&em[x])||x;if(v===x)op.selected=true;inp.appendChild(op)});inp.onchange=()=>setP(S.cfg,o.path,inp.value)}
    else if(o.type==='number'||o.type==='integer'){inp=document.createElement('input');inp.type='number';inp.step=o.type==='integer'?'1':'any';inp.value=v;inp.onchange=()=>setP(S.cfg,o.path,Number(inp.value))}
    else if(o.type==='string'){inp=document.createElement('input');inp.type='text';inp.value=v;inp.onchange=()=>setP(S.cfg,o.path,inp.value)}
    else{inp=document.createElement('textarea');inp.rows=2;inp.value=JSON.stringify(v);inp.onchange=()=>{try{setP(S.cfg,o.path,JSON.parse(inp.value))}catch(e){}}}
    row.appendChild(lab);row.appendChild(inp);box.appendChild(row)
  });
}
async function boot(){
  const r=await fetch('/api/state');S=await r.json();
  renderStrength();renderLocale();renderOpts();
  $('save').onclick=async()=>{const res=await fetch('/api/config',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(S.cfg)});const j=await res.json();$('msg').textContent=j.ok?'已保存':'保存失败';setTimeout(()=>$('msg').textContent='',2000)};
}
boot();
</script></body></html>`;

function cmdBuild(args) {
  const cfgPath = configPathFromArgs(args);
  const si = args.indexOf('--strength');
  const so = si !== -1 ? args[si + 1] : undefined;
  const { resolved } = resolveConfig(cfgPath, so);
  const base = path.dirname(cfgPath);
  const input = path.resolve(base, resolved.input);
  const output = path.resolve(base, resolved.output);
  const summary = pack({ input, output, config: resolved });
  console.log(`Sahanaz WebVM build (strength=${resolved.strength})`);
  console.log(`  input      : ${input}`);
  console.log(`  output     : ${output}`);
  console.log(`  files      : ${summary.files} (transformed ${summary.transformed})`);
  console.log(`  virtualized: ${summary.virtualized} functions`);
  console.log(`  runtime    : sah-runtime.js${(!resolved.detectors || resolved.detectors.mode !== 'off') ? ' + sah-guard.js' : ''}`);
  return 0;
}

function cmdUi(args) {
  const portIdx = args.indexOf('--port');
  const port = portIdx !== -1 ? Number(args[portIdx + 1]) : 7331;
  const cfgPath = configPathFromArgs(args);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(PANEL_HTML);
    }
    if (req.method === 'GET' && url.pathname === '/api/state') {
      const { user, schema, strength } = resolveConfig(cfgPath);
      const locale = user.locale || 'ZH_CN';
      const body = JSON.stringify({ cfg: user, schema, profiles: readJson(PROFILES_PATH).presets, i18n: loadI18n(locale), strength });
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(body);
    }
    if (req.method === 'GET' && url.pathname === '/api/i18n') {
      const locale = ['ZH_CN', 'TW_ZH', 'Eng'].includes(url.searchParams.get('locale')) ? url.searchParams.get('locale') : 'ZH_CN';
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(loadI18n(locale)));
    }
    if (req.method === 'POST' && url.pathname === '/api/config') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        try {
          const cfg = JSON.parse(raw);
          fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true, path: cfgPath }));
        } catch (e) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: String(e) }));
        }
      });
      return;
    }
    res.writeHead(404); res.end('not found');
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Sahanaz WebVM panel: http://127.0.0.1:${port}  (config: ${cfgPath})`);
    console.log('local only. Ctrl+C to stop.');
  });
  return 0;
}

function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const table = { init: cmdInit, validate: cmdValidate, plan: cmdPlan, build: cmdBuild, ui: cmdUi };
  if (!table[cmd]) {
    console.log('sah-pack — Sahanaz WebVM CLI (v0.1)');
    console.log('  init                 create ./sah.config.json from the full config');
    console.log('  validate             validate config against schema');
    console.log('  plan [--strength x]  print resolved protection plan (config stage)');
    console.log('  build [--strength x] pack input dir into output dir (VM + runtime + guard)');
    console.log('  ui [--port 7331]     local config panel (127.0.0.1 only)');
    return 0;
  }
  const code = table[cmd](args);
  if (code) process.exit(code);
}

main();
