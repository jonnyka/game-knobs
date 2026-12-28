#!/usr/bin/env node
// knobs: change the numbers and colours in a game's source while the game runs.

import { spawn } from 'node:child_process';
import { existsSync, openSync, readFileSync, readdirSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Index } from './lib/index.mjs';
import { slash } from './lib/paths.mjs';
import { findGame, HOME, portFor, settings, Store } from './lib/store.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const HELP = `knobs [game]                         open the game with the panel (F10 hides and shows it)
knobs <game> --lan                   also reachable from the Deck or the phone
knobs <game> --no-open               start the server and print the address
knobs find <game> <words>            search values by name, comment, value or file.ts:120
knobs board <game> "<name>" <knob>.. put values on a board; knob = name, view.ts#NAME, view.ts:120,
                                     each with an optional range NAME:0.5..2 and note NAME=text
knobs boards <game> [--drop <name>]  list boards, or remove one
knobs wait <game>                    block until the next save, then print it
knobs saved <game> [n]               print the last n saves (file:line, old, new)
knobs ls                             running servers
knobs stop <game>|--all              stop a server
knobs projects [folder]              set the folder that holds your games, so a name is enough

<game> is a path such as . or ../my-game. It works with Vite and with plain HTML and JavaScript.`;

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--') || a === '-h'));
const rest = args.filter((a) => !flags.has(a));

/** Asks the server itself, because a pid alone may belong to another program by now. */
const alive = async (s) => {
  if (!s) return false;
  try {
    const host = !s.address || /^(::|0\.0\.0\.0)$/.test(s.address) ? '127.0.0.1' : s.address; // localhost may be IPv4 or IPv6
    const res = await fetch(`http://${host.includes(':') ? `[${host}]` : host}:${s.port}/__knobs/ping`, { signal: AbortSignal.timeout(2000) });
    return (await res.json()).pid === s.pid;
  } catch {
    return false;
  }
};
const openPage = (url) => {
  const [cmd, ...a] = { darwin: ['open', url], win32: ['cmd', '/c', 'start', '""', url] }[process.platform] ?? ['xdg-open', url];
  spawn(cmd, a, { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).on('error', () => {}).unref();
};
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const lanIp = () => Object.values(networkInterfaces()).flat().find((n) => n.family === 'IPv4' && !n.internal)?.address;

const printSave = (s, repo, root) => {
  console.log(`${s.at.slice(0, 16).replace('T', ' ')} UTC${s.undo ? '  undo' : ''}${s.board ? `  board "${s.board}"` : ''}`);
  for (const v of s.saved) console.log(`  ${slash(relative(repo, join(root, v.file)))}:${v.line}  ${v.id.split('#')[1]}  ${v.was} -> ${v.now}`);
};

async function start(game) {
  const { name, base, root } = findGame(game);
  const store = new Store(name);
  const lan = flags.has('--lan');
  let s = store.server;
  let up = await alive(s);
  if (up && lan && !s.lan) {
    process.kill(s.pid);
    await sleep(600);
    up = false;
  }
  if (!up) {
    const port = await portFor(name);
    const log = join(store.dir, 'server.log');
    const out = openSync(log, 'w');
    const child = spawn(process.execPath, [join(HERE, 'lib/serve.mjs')], {
      cwd: root, detached: true, windowsHide: true, stdio: ['ignore', out, out],
      env: { ...process.env, KNOBS_HOME: HOME, KNOBS_GAME: base, KNOBS_NAME: name, KNOBS_PORT: String(port), KNOBS_LAN: lan ? '1' : '' },
    });
    child.unref();
    let gone = false;
    child.on('exit', () => (gone = true));
    for (let i = 0; !readFileSync(log, 'utf8').includes('knobs ready'); i++) {
      const said = readFileSync(log, 'utf8');
      if (gone && /EADDRINUSE|already in use/.test(said)) throw new Error(`Port ${port} is taken by another program. Close it, or change the port of "${name}" in ${join(HOME, 'ports.json')}.`);
      if (gone || i > 300) throw new Error(`The server did not start:\n${/^Error: (.+)/m.exec(said)?.[1] ?? said.slice(-2000)}\nThe full log is ${log}`);
      await sleep(100);
    }
    s = store.server;
  }
  return { s, name };
}

const specs = (index, list) =>
  list.map((raw) => {
    let spec = raw;
    let note;
    const eq = spec.indexOf('=');
    if (eq > 0) [spec, note] = [spec.slice(0, eq), spec.slice(eq + 1)];
    const range = /:(-?[\d.]+)\.\.(-?[\d.]+)$/.exec(spec);
    if (range) spec = spec.slice(0, range.index);
    const fits = index.resolve(spec);
    if (!fits.length) throw new Error(`Nothing matches ${spec}. Try: knobs find <game> <words>`);
    const files = new Set(fits.map((f) => `${f.file}#${f.root}`));
    if (files.size > 1 && !/:\d+$/.test(spec)) throw new Error(`${spec} fits more than one:\n${[...files].map((f) => `  ${f}`).join('\n')}`);
    return fits.map((e) => ({ id: e.id, ...(range && { min: Number(range[1]), max: Number(range[2]) }), ...(note && { note }) }));
  }).flat();

const commands = {
  async find([game, ...q]) {
    const { root, vite } = findGame(game);
    const { total, items } = new Index(root, vite).build().search(q.join(' '), { limit: 40 });
    for (const e of items) console.log(`${e.id}  = ${e.raw}${e.mode === 'once' ? '  (needs a reload)' : ''}   :${e.line}${e.comment || e.about ? `   ${(e.comment || e.about).slice(0, 90)}` : ''}`);
    console.log(total > items.length ? `${items.length} of ${total}` : `${total} found`);
  },
  async board([game, title, ...knobs]) {
    if (!title || !knobs.length) throw new Error('knobs board <game> "<name>" <knob>...');
    const { name, root, vite } = findGame(game);
    const store = new Store(name);
    const items = specs(new Index(root, vite).build(), knobs);
    store.boards = [...store.boards.filter((b) => b.name !== title), { name: title, items }];
    console.log(`Board "${title}" has ${items.length} values. ${(await alive(store.server)) ? 'The open panel shows it now. Reload the game to make values inside functions live.' : `Open it with: knobs ${game}`}`);
  },
  async boards([game]) {
    const store = new Store(findGame(game).name);
    if (flags.has('--drop')) store.boards = store.boards.filter((b) => b.name !== args[args.indexOf('--drop') + 1]);
    for (const b of store.boards) console.log(`${b.name}: ${b.items.map((i) => i.id.split('#')[1]).join(', ')}`);
  },
  async wait([game]) {
    const { name, root, repo } = findGame(game);
    const store = new Store(name);
    const n = store.saves.length;
    console.error('Waiting for the next save');
    while (store.saves.length === n) await sleep(1000);
    store.saves.slice(n).forEach((s) => printSave(s, repo, root));
  },
  async saved([game, n = 1]) {
    const { name, root, repo } = findGame(game);
    const all = new Store(name).saves.slice(-Number(n));
    if (!all.length) console.log('No saves yet');
    all.forEach((s) => printSave(s, repo, root));
  },
  async ls() {
    let any = false;
    for (const d of existsSync(HOME) ? readdirSync(HOME, { withFileTypes: true }) : []) {
      if (!d.isDirectory()) continue;
      const s = new Store(d.name).server;
      if (!(await alive(s))) continue;
      any = true;
      console.log(`${d.name}  http://localhost:${s.port}/  pid ${s.pid}${s.lan ? '  lan' : ''}`);
    }
    if (!any) console.log('No servers running');
  },
  async stop([game]) {
    const names = flags.has('--all') ? readdirSync(HOME, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : [findGame(game).name];
    for (const n of names) {
      const s = new Store(n).server;
      if (!(await alive(s))) continue;
      process.kill(s.pid);
      console.log(`Stopped ${n}`);
    }
  },
  async projects([dir]) {
    if (dir) {
      if (!existsSync(dir)) throw new Error(`No folder ${resolve(dir)}`);
      settings.projects = resolve(dir);
    }
    console.log(settings.projects ?? 'No projects folder set. Use a path such as . for the game.');
  },
};

try {
  const [first, ...more] = rest;
  if (flags.has('--help') || flags.has('-h') || first === 'help') console.log(HELP);
  else if (Object.hasOwn(commands, first ?? '')) await commands[first](more);
  else {
    const { s } = await start(first ?? '.');
    const url = `http://localhost:${s.port}/?knobs`;
    console.log(url);
    if (s.lan) console.log(`Game on another device: http://${lanIp()}:${s.port}/\nPanel on another device: http://${lanIp()}:${s.port}/__knobs/`);
    if (!flags.has('--no-open')) openPage(url);
  }
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
