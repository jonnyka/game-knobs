// Which folder and which kind of game the command line picks.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

const HOME = realpathSync.native(mkdtempSync(join(tmpdir(), 'knobs-find-')));
process.env.KNOBS_HOME = join(HOME, 'home');
const { findGame, findVite, portFor, settings, viteConfig } = await import('../lib/store.mjs');

let n = 0;
const make = (files) => {
  const dir = join(HOME, `p${n++}`);
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), typeof text === 'string' ? text : JSON.stringify(text));
  }
  return dir;
};
const VITE = { devDependencies: { vite: '^6.0.0' } };

test('a page next to its Vite project', () => {
  const dir = make({ 'index.html': '', 'package.json': VITE });
  const g = findGame(dir);
  assert.deepEqual([g.root, g.home, g.vite], [dir, dir, true]);
  assert.throws(() => findVite(g.home), /Run npm install/);
});

test('plain HTML, at the top or in a usual folder', () => {
  const top = make({ 'index.html': '' });
  assert.deepEqual([findGame(top).root, findGame(top).vite], [top, false]);
  const web = make({ 'web/index.html': '', 'README.md': '' });
  assert.deepEqual([findGame(web).root, findGame(web).repo], [join(web, 'web'), web]);
});

test('a Vite project that keeps its page in src', () => {
  const dir = make({ 'src/index.html': '', 'vite.config.js': '', 'package.json': VITE });
  const g = findGame(dir);
  assert.deepEqual([g.root, g.home, g.vite], [join(dir, 'src'), dir, true]);
  assert.equal(viteConfig(g.home), join(dir, 'vite.config.js'));
});

test('a Vite config that names another folder as its root', () => {
  const plain = make({ 'index.html': 'landing page', 'client/index.html': '', 'package.json': VITE, 'vite.config.js': "export default { root: 'client' }" });
  assert.equal(findGame(plain).root, join(plain, 'client'));
  const built = make({ 'game-files/index.html': '', 'package.json': VITE, 'vite.config.ts': "export default { root: resolve(__dirname, './game-files') }".replace('__dirname, ', '') });
  assert.equal(findGame(built).root, join(built, 'game-files'));
});

test('a config named in the dev script', () => {
  const dir = make({ 'index.html': '', 'vite/config.dev.mjs': '', 'package.json': { ...VITE, scripts: { dev: 'node log.js & vite --config vite/config.dev.mjs' } } });
  assert.equal(viteConfig(findGame(dir).home), join(dir, 'vite/config.dev.mjs'));
});

test('one game in a folder with another name, or several', () => {
  const one = make({ 'app/package.json': VITE, 'threejs/index.html': '', 'threejs/package.json': VITE, 'dist/index.html': '', 'docs/index.html': '' });
  assert.deepEqual([findGame(one).root, findGame(one).repo], [join(one, 'threejs'), one]);
  const two = make({ 'pong/index.html': '', 'snake/index.html': '' });
  assert.throws(() => findGame(two), /holds 2 games.*pong, snake/);
});

test('says why a project does not work', () => {
  assert.throws(() => findGame(make({ 'package.json': { dependencies: { next: '15' } } })), /built with Next\.js/);
  assert.throws(() => findGame(make({ 'index.html': '', 'package.json': { devDependencies: { webpack: '5' } } })), /built with webpack/);
  assert.throws(() => findGame(make({ 'package.json': { devDependencies: { vite: '6', '@sveltejs/kit': '2' } } })), /built with SvelteKit/);
  assert.throws(() => findGame(make({ 'app/package.json': { devDependencies: { vite: '6', '@sveltejs/kit': '2' } }, 'landing/index.html': '', 'promo/index.html': '' })), /built with SvelteKit/);
  assert.throws(() => findGame(make({ 'main.py': '' })), /no index\.html/);
  assert.throws(() => findGame(join(HOME, 'nothing-here')), /No folder/);
});

test('a game in the projects folder goes by its name', () => {
  const all = make({ 'pong/index.html': '', 'snake/web/index.html': '' });
  settings.projects = all;
  assert.equal(findGame('pong').name, 'pong');
  assert.equal(findGame('snake').name, 'snake');
  assert.equal(findGame(join(all, 'snake')).name, 'snake');
  assert.match(findGame(make({ 'index.html': '' })).name, /^p\d+-[0-9a-f]{6}$/, 'a folder elsewhere gets a hash, so two never share a board');
});

test('ports skip the ones browsers block, and stay the same', async () => {
  writeFileSync(join(process.env.KNOBS_HOME, 'ports.json'), JSON.stringify({ a: 5059 }));
  assert.equal(await portFor('b'), 5062);
  assert.equal(await portFor('b'), 5062);
  const many = await Promise.all(['c', 'd', 'e', 'f'].map(portFor));
  assert.equal(new Set(many).size, 4, 'games started together get different ports');
});
