// Files knobs keeps per game: unsaved values, boards and the log of saves.

import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

export const HOME = resolve(process.env.KNOBS_HOME ?? join(homedir(), '.cache', 'knobs'));

const json = (file, other) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return other;
  }
};

const list = (dir) => (existsSync(dir) ? readdirSync(dir) : []);
const packageOf = (dir) => json(join(dir, 'package.json'), {});
const depsOf = (dir) => ({ ...packageOf(dir).dependencies, ...packageOf(dir).devDependencies });
const CONFIG = /^vite\.config\.[mc]?[jt]s$/;
const hasPage = (dir) => existsSync(join(dir, 'index.html'));

export const usesVite = (dir) => list(dir).some((f) => CONFIG.test(f)) || Boolean(depsOf(dir).vite) || existsSync(join(dir, 'node_modules', 'vite'));

/** Tools that build the page themselves, so the files on disk are not what the browser runs. */
const BUILDERS = { next: 'Next.js', nuxt: 'Nuxt', astro: 'Astro', '@sveltejs/kit': 'SvelteKit', '@angular/core': 'Angular', webpack: 'webpack', parcel: 'Parcel', rollup: 'Rollup', esbuild: 'esbuild' };

/** The folder that holds all the games, when one is set, so a game can be named instead of pathed. */
export const settings = {
  get projects() {
    return json(join(HOME, 'config.json'), {}).projects;
  },
  set projects(dir) {
    mkdirSync(HOME, { recursive: true });
    writeFileSync(join(HOME, 'config.json'), JSON.stringify({ projects: dir }, null, 1));
  },
};

const APP_DIRS = ['app', 'web', 'client', 'game', 'public', 'www', 'src'];
const NOT_GAMES = /^(\.|_|node_modules$|(dist|build|out|docs?|coverage|release|marketing|sites?|website|landing|tests?|examples?|tools)\b)/;

/** The native call also turns short Windows names such as RUNNER~1 into long ones, but it renames network drives. */
const realPath = (dir) => {
  const full = realpathSync.native(dir);
  return full.startsWith('\\\\') && !dir.startsWith('\\\\') ? realpathSync(dir) : full;
};

/** SvelteKit uses Vite, but it makes its pages itself. */
const refuseBuilt = (base, dirs, vite) => {
  const tools = Object.keys(BUILDERS).filter((k) => dirs.some((d) => d && depsOf(d)[k]));
  const by = tools.includes('@sveltejs/kit') ? '@sveltejs/kit' : !vite && tools[0];
  if (by) throw new Error(`${base} is built with ${BUILDERS[by]}, which knobs does not support. It works with Vite and with plain HTML and JavaScript.`);
};

/** The folder a Vite config names as its root, read from the text because running it needs Vite. */
const viteRoot = (dir) => {
  const file = list(dir).find((f) => CONFIG.test(f));
  const named = file && /\broot\s*:\s*(?:[\w.]+\([^)'"`\n]*)?['"`]([\w./-]+)['"`]/.exec(readFileSync(join(dir, file), 'utf8'))?.[1];
  return named && resolve(dir, named);
};

/** Finds the page to serve for a folder, or for a game name inside the projects folder. */
export function findGame(arg = '.') {
  const { projects } = settings;
  const named = projects && !/^[.~]/.test(arg) && !isAbsolute(arg) && join(projects, arg);
  const at = named && existsSync(named) ? named : resolve(arg);
  if (!existsSync(at)) throw new Error(`No folder ${at}`);
  if (!statSync(at).isDirectory()) throw new Error(`${at} is a file. Give the folder it is in.`);
  const base = realPath(at); // Vite names modules by their real path
  const pages = [viteRoot(base), base, ...APP_DIRS.map((d) => join(base, d))].filter((d) => d && hasPage(d));
  if (!pages.length) {
    for (const d of APP_DIRS) refuseBuilt(base, [join(base, d)], usesVite(join(base, d)));
    const below = list(base).filter((d) => !NOT_GAMES.test(d)).map((d) => join(base, d)).filter(hasPage);
    if (below.length > 1) throw new Error(`${base} holds ${below.length} games. Name one of them: ${below.map((d) => basename(d)).join(', ')}`);
    pages.push(...below);
  }
  const root = (viteRoot(base) === pages[0] && pages[0]) || (pages.find(usesVite) ?? pages[0]);
  const home = root && !usesVite(root) && usesVite(base) ? base : root;
  const vite = Boolean(home) && usesVite(home);
  refuseBuilt(base, [base, root], vite);
  if (!root) throw new Error(`${base} has no index.html, and neither do the folders in it.`);
  const up = dirname(root);
  const inside = root !== base || (APP_DIRS.includes(basename(root)) && ['.git', 'package.json'].some((f) => existsSync(join(up, f))));
  const repo = inside ? up : root;
  const main = projects && existsSync(projects) && dirname(repo) === realPath(projects);
  const title = basename(repo);
  const name = main ? title : `${title}-${createHash('sha1').update(root).digest('hex').slice(0, 6)}`;
  return { name, title, base, root, repo, home, vite };
}

/** The project's own Vite, which may sit further up in a workspace. */
export function findVite(home) {
  try {
    return join(dirname(createRequire(join(home, 'package.json')).resolve('vite/package.json')), 'dist', 'node', 'index.js');
  } catch {
    throw new Error(`${home} uses Vite, but Vite is not installed there. Run npm install in that folder first.`);
  }
}

/** Some templates keep the config in a subfolder and name it in the dev script. */
export function viteConfig(home) {
  const named = /\bvite\b[^&|;]*?(?:--config|-c)[ =]["']?([^\s"'&|;]+)/.exec(packageOf(home).scripts?.dev ?? '')?.[1];
  const file = named ?? list(home).find((f) => CONFIG.test(f));
  return file && existsSync(join(home, file)) ? join(home, file) : undefined;
}

export class Store {
  constructor(name) {
    this.dir = join(HOME, name);
    mkdirSync(this.dir, { recursive: true });
    this.name = name;
  }

  file(f) {
    return join(this.dir, f);
  }

  get drafts() {
    return json(this.file('drafts.json'), []);
  }

  set drafts(v) {
    writeFileSync(this.file('drafts.json'), JSON.stringify(v, null, 1));
  }

  get boards() {
    return json(this.file('boards.json'), []);
  }

  set boards(v) {
    writeFileSync(this.file('boards.json'), JSON.stringify(v, null, 1));
  }

  get server() {
    return json(this.file('server.json'), null);
  }

  set server(v) {
    writeFileSync(this.file('server.json'), JSON.stringify(v));
  }

  get saves() {
    const f = this.file('saves.jsonl');
    return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  }

  addSave(s) {
    appendFileSync(this.file('saves.jsonl'), `${JSON.stringify(s)}\n`);
  }
}

const answers = (port, host) => new Promise((ok) => {
  const s = connect(port, host, () => {
    s.destroy();
    ok(true);
  });
  s.once('error', () => ok(false));
});
const taken = async (port) => (await answers(port, '127.0.0.1')) || answers(port, '::1');

/** Browsers refuse to open these. */
const BLOCKED = new Set([5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697]);

/** Each game keeps its port, because browser saves belong to the port. */
export async function portFor(name) {
  mkdirSync(HOME, { recursive: true });
  const file = join(HOME, 'ports.json');
  const known = json(file, {})[name];
  if (known) return known;

  // two games may start at the same moment
  const lock = join(HOME, 'ports.lock');
  for (let i = 0; i < 60; i++) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      await new Promise((ok) => setTimeout(ok, 50));
    }
  }
  try {
    const ports = json(file, {});
    let port = Math.max(4509, ...Object.values(ports)) + 1;
    while (BLOCKED.has(port) || (await taken(port))) port++;
    ports[name] ??= port;
    writeFileSync(file, JSON.stringify(ports, null, 1));
    return ports[name];
  } finally {
    if (existsSync(lock)) rmdirSync(lock);
  }
}
