// A throwaway copy of a test game with its own KNOBS_HOME, so tests never touch the originals or real boards.

import { cpSync, existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));

/** The Vite game borrows Vite and three.js from here. KNOBS_MODULES points it at another version. */
const MODULES = process.env.KNOBS_MODULES ?? join(HERE, '..', 'node_modules');

export function copyGame(name, lastPort) {
  const dir = mkdtempSync(join(tmpdir(), 'knobs-test-')); // may be a short Windows name or a link, as a user could type
  const root = join(dir, name);
  cpSync(join(HERE, 'games', name), root, { recursive: true });
  if (existsSync(join(root, 'vite.config.js'))) symlinkSync(MODULES, join(root, 'node_modules'), 'junction');
  const home = join(dir, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'ports.json'), JSON.stringify({ x: lastPort }));
  return { root, home };
}
