import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { preview } from 'vite';
import { bundles, frameworks, makeSites } from '../matrix.mjs';

// Only the generated fixtures exist on the ephemeral CI runner's preview server.
export default async function setup() {
  const root = mkdtempSync(path.join(tmpdir(), 'webvm-browser-'));
  const remove = () => rmSync(root, { recursive: true, force: true });
  try {
    for (const bundler of Object.keys(bundles)) {
      for (const framework of frameworks) {
        await makeSites(bundler, framework, path.join(root, 'dist', bundler, framework));
      }
    }
    const server = await preview({
      root, appType: 'mpa', configFile: false, publicDir: false, logLevel: 'silent',
      preview: { host: '127.0.0.1', port: 0, open: false }
    });
    process.env.WEBVM_TEST_ORIGIN = 'http://127.0.0.1:' + server.httpServer.address().port;
    return async () => {
      try { await server.close(); } finally { remove(); }
    };
  } catch (error) {
    remove();
    throw error;
  }
}
