// Starts each kind of game through the command line and changes a value the way the panel does. Needs no browser.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { copyGame } from './copy.mjs';

const BIN = fileURLToPath(new URL('../bin.mjs', import.meta.url));

const open = (name, port) => {
  const { root, home } = copyGame(name, port);
  const cli = (...a) => execFileSync(process.execPath, [BIN, ...a], { encoding: 'utf8', env: { ...process.env, KNOBS_HOME: home } });
  const url = new URL(cli(root, '--no-open').trim().split('\n')[0]);
  const [mine] = readdirSync(home, { withFileTypes: true }).filter((d) => d.isDirectory());
  const { address } = JSON.parse(readFileSync(join(home, mine.name, 'server.json'), 'utf8')); // localhost may be IPv4 or IPv6
  /** Plain node:http, because fetch tidies paths such as /../ before sending them. */
  const get = (path, headers = {}) => new Promise((ok, no) => {
    request({ host: address, port: url.port, path, headers: { host: url.host, ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (d) => (text += d)).on('end', () => ok({ status: res.statusCode, headers: res.headers, type: res.headers['content-type'] ?? '', text }));
    }).on('error', no).end();
  });
  const dial = (origin) => new Promise((ok, no) => {
    const ws = new WebSocket(`ws://${address.includes(':') ? `[${address}]` : address}:${url.port}/__knobs/ws?role=panel`, { origin, headers: { host: url.host } });
    ws.once('open', () => ok(ws)).once('error', no);
  });
  /** Changes one value and presses Save, like the panel. */
  const save = async (id, value) => {
    const ws = await dial(url.origin);
    const saved = new Promise((ok, no) => {
      const late = setTimeout(() => no(new Error('nothing was saved')), 5000);
      ws.on('message', (d) => {
        const m = JSON.parse(d);
        if (m.t !== 'saved') return;
        clearTimeout(late);
        ok(m);
      });
    });
    ws.send(JSON.stringify({ t: 'set', items: [{ id, value }] }));
    ws.send(JSON.stringify({ t: 'save' }));
    assert.deepEqual(await saved, { t: 'saved', count: 1, refused: [] });
    ws.close();
  };
  return { root, cli, get, dial, save, read: (f) => readFileSync(join(root, f), 'utf8') };
};

test('a game made of modules, with an import map', async () => {
  const g = open('modules', 4800);
  try {
    const page = await g.get('/');
    assert.match(page.text, /^<!doctype html><script>/i);
    assert.match(page.text, /"tiny": "\.\/vendor\/tiny\.js"/);
    const cfg = await g.get('/js/cfg.js');
    assert.match(cfg.type, /text\/javascript/);
    assert.match(cfg.text, /export let {3}SPEED = 3;[\s\S]*__knobs\?\.mod\("js\/cfg\.js"/);
    assert.equal((await g.get('/vendor/tiny.js')).text, g.read('vendor/tiny.js'), 'libraries are sent as they are');
    assert.match((await g.get('/assets/level.json')).type, /application\/json/);
    await g.save('js/cfg.js#SPEED', 8);
    assert.match(g.read('js/cfg.js'), /SPEED = 8;/);
    assert.match(g.cli('saved', g.root), /js\/cfg\.js:2 {2}SPEED {2}3 -> 8/);
  } finally {
    assert.match(g.cli('stop', g.root), /Stopped/);
  }
});

test('the file server stays inside the game and answers ranges', async () => {
  const g = open('classic', 4810);
  try {
    for (const path of ['/../home/ports.json', '/%2e%2e/home/ports.json', '/..%2fhome/ports.json', '/..%5chome%5cports.json', '/.git/HEAD', '/nope.png', '/%zz']) {
      assert.equal((await g.get(path)).status, 404, path);
    }
    const part = await g.get('/notes.txt', { range: 'bytes=2-4' });
    assert.equal(part.status, 206);
    assert.equal(part.text, 'cde');
    assert.equal(part.headers['content-range'], 'bytes 2-4/10');
    assert.match((await g.get('/index.html')).text, /<head><script>/);
    assert.equal((await g.get('/', { host: 'evil.example' })).status, 403, 'another host name is refused');
    for (const origin of ['null', 'x', 'https://evil.example']) await assert.rejects(g.dial(origin), `a page from ${origin} is refused`);
    writeFileSync(join(g.root, 'old.html'), Buffer.from('<p>caf\xe9</p><script>const SPEED = 3; go(() => SPEED);</script>', 'latin1'));
    const old = await g.get('/old.html');
    assert.equal(old.type, 'text/html', 'a page in an older encoding keeps its own');
    assert.doesNotMatch(old.text, /mod\("old\.html/, 'and its values are left alone');
  } finally {
    g.cli('stop', g.root);
  }
});

test('a whole game in one HTML file', async () => {
  const g = open('single', 4820);
  try {
    const before = g.read('index.html');
    assert.match(g.cli('find', g.root, 'box moves'), /index\.html#SPEED {2}= 3 {3}:16/);
    assert.doesNotMatch(g.cli('find', g.root, 'old'), /OLD/, 'a script inside an HTML comment is left out');
    const page = await g.get('/');
    assert.match(page.text, /__knobs\?\.mod\("index\.html",[\s\S]*__knobs\?\.mod\("index\.html#1",/, 'each script registers its own values');
    await g.save('index.html#TALL', 75);
    await g.save('index.html#LOOK.box', '#00ff88');
    assert.equal(g.read('index.html'), before.replace('TALL = 60', 'TALL = 75').replace('"#ff8800"', '"#00ff88"'));
  } finally {
    g.cli('stop', g.root);
  }
});

test('a Vite game', async () => {
  const g = open('vite', 4830);
  try {
    assert.match((await g.get('/', { accept: 'text/html' })).text, /__knobs/);
    assert.match((await g.get('/src/cfg.ts')).text, /__knobs\?\.mod\("src\/cfg\.ts"/);
    await g.save('src/cfg.ts#SIZE', 95);
    assert.match(g.read('src/cfg.ts'), /SIZE = 95;/);
    assert.match(g.cli('ls'), /^vite-/);
  } finally {
    g.cli('stop', g.root);
  }
  assert.match(g.cli('ls'), /No servers running/);
});
