// The detached server for one game. Started by bin.mjs with KNOBS_* set.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { knobs } from './plugin.mjs';
import { serveStatic } from './static.mjs';
import { findGame, findVite, Store, viteConfig } from './store.mjs';

const { KNOBS_GAME, KNOBS_NAME, KNOBS_PORT, KNOBS_LAN } = process.env;
const { title, root, repo, home, vite } = findGame(KNOBS_GAME);
const port = Number(KNOBS_PORT);
const lan = Boolean(KNOBS_LAN);
const store = new Store(KNOBS_NAME);

const branch = (() => {
  try {
    return /refs\/heads\/(.+)/.exec(readFileSync(join(repo, '.git', 'HEAD'), 'utf8'))?.[1] ?? '';
  } catch {
    return '';
  }
})();

let server = null;
const stop = async () => {
  await server?.close().catch(() => {});
  process.exit(0);
};
const plugin = knobs({ store, root, vite, title: branch && !/^(main|master)$/.test(branch) ? `${title} (${branch})` : title, onIdle: stop });

if (vite) {
  const { createServer } = await import(pathToFileURL(findVite(home)).href);
  server = await createServer({
    root,
    configFile: viteConfig(home),
    cacheDir: join(store.dir, 'node_modules', '.vite'),
    clearScreen: false,
    server: { port, strictPort: true, host: lan ? true : 'localhost', open: false },
    plugins: [plugin],
  });
} else server = serveStatic({ root, port, lan, plugin });

process.on('SIGTERM', stop);
await server.listen();
const { address } = server.httpServer.address();
store.server = { pid: process.pid, port, address, lan, root };
console.log(`knobs ready ${KNOBS_NAME} ${port}`);
