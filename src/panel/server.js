'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { readProject, writeProject } = require('../config/project');
const { resolveProjectConfig, inactiveOptions } = require('../config/resolve');
const { schema } = require('../config/validate');
const { presets: profiles } = require('../../root/sahanaz1337/sah.profiles.json');
const languages = new Map(['ZH_CN', 'TW_ZH', 'Eng'].map(locale =>
  [locale, require('../../root/sahanaz1337/i18n/' + locale + '.json')]));
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/panel.css', ['panel.css', 'text/css']],
  ['/panel.js', ['panel.js', 'text/javascript']]
]);

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function createPanel(file) {
  return http.createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    const fail = error => json(res, error.status || 400, {
      ok: false, error: error.message, errors: error.errors || [error.message]
    });
    try {
      const port = req.socket.localPort;
      const hosts = ['127.0.0.1:' + port, 'localhost:' + port];
      if (!hosts.includes(req.headers.host) ||
          (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host)) {
        return json(res, 403, { ok: false, error: 'Local panel requests only' });
      }
      const url = new URL(req.url, 'http://127.0.0.1');
      const route = url.pathname;
      if (req.method === 'GET' && assets.has(route)) {
        const [name, contentType] = assets.get(route);
        const body = fs.readFileSync(path.join(__dirname, name));
        res.writeHead(200, { 'Content-Type': contentType + '; charset=utf-8' });
        return res.end(body);
      }
      if (req.method === 'GET' && route === '/api/state') {
        const { cfg, revision } = readProject(file, true);
        const { resolved, diagnostics } = resolveProjectConfig(cfg);
        return json(res, 200, { cfg, revision, resolved, diagnostics, inactive: inactiveOptions(resolved), schema, profiles, path: file,
          strength: resolved.strength, i18n: languages.get(resolved.locale) });
      }
      if (req.method === 'GET' && route === '/api/i18n') {
        return json(res, 200, languages.get(url.searchParams.get('locale')) || languages.get('ZH_CN'));
      }
      if (req.method !== 'POST' || !['/api/resolve', '/api/config'].includes(route)) {
        return json(res, 404, { ok: false, error: 'Not found' });
      }
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
        return json(res, 415, { ok: false, error: 'Expected application/json' });
      }
      let bytes = 0;
      const chunks = [];
      req.on('data', chunk => {
        bytes += chunk.length;
        if (bytes <= 1024 * 1024) chunks.push(chunk);
        else if (!res.writableEnded) json(res, 413, { ok: false, error: 'Limit: 1 MiB' });
      });
      req.on('end', () => {
        if (res.writableEnded) return;
        try {
          const cfg = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const { resolved, diagnostics } = resolveProjectConfig(cfg);
          if (route === '/api/resolve') return json(res, 200, { ok: true, resolved, diagnostics, inactive: inactiveOptions(resolved) });
          const revision = writeProject(file, cfg, req.headers['x-config-revision']);
          json(res, 200, { ok: true, revision, resolved, diagnostics, inactive: inactiveOptions(resolved), path: file });
        } catch (error) { fail(error); }
      });
    } catch (error) { fail(error); }
  });
}

module.exports = { createPanel };
