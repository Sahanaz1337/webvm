'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { createPanel } = require('../src/panel/server');

async function panel(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'webvm panel '));
  const file = path.join(dir, '项目', 'sah.config.json');
  const server = createPanel(file);
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections?.();
    await closed;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const get = route => fetch(origin + route);
  const state = async () => (await get('/api/state')).json();
  const post = (route, body, revision, headers) => fetch(origin + route, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json',
      ...(revision && { 'x-config-revision': revision }), ...headers },
    body, duplex: 'half'
  });
  return { file, get, state, post, origin };
}

module.exports = { panel };
