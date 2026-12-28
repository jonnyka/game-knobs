// Checks the command line against the test game: node e2e/cli.mjs
// Covers wait, saved, --lan, who may connect, and a git worktree.

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, readlinkSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { copyGame } from '../test/copy.mjs';

const { root, home } = copyGame('vite', 4760);
process.env.KNOBS_HOME = home;
const bin = fileURLToPath(new URL('../bin.mjs', import.meta.url));
const cli = (...a) => execFileSync(process.execPath, [bin, ...a], { encoding: 'utf8' });
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const dial = (url, origin) => new Promise((ok) => {
  const ws = new WebSocket(url, { origin });
  ws.once('open', () => ok(ws));
  ws.once('error', () => ok(null));
});
const tree = `${root}-tree`;
let step = 'start';
try {
  const out = cli(root, '--lan', '--no-open');
  const local = new URL(out.split('\n')[0]).origin;
  const far = /Game on another device: (http:\S+?)\/\n/.exec(out)?.[1];

  step = 'lan';
  assert.ok(far, 'prints the LAN address');
  assert.equal((await fetch(`${far}/`)).status, 200);
  assert.equal((await fetch(`${far}/__knobs/`)).status, 200);
  const phone = await dial(`${far.replace('http', 'ws')}/__knobs/ws?role=panel`, far);
  assert.ok(phone, 'a panel on another device connects');

  step = 'other sites are refused';
  const hub = `${local.replace('http', 'ws')}/__knobs/ws?role=panel`;
  assert.equal(await dial(hub, 'https://example.com'), null);
  assert.equal(await dial(hub, undefined), null);

  step = 'wait';
  const waiting = spawn(process.execPath, [bin, 'wait', root]);
  let printed = '';
  waiting.stdout.on('data', (d) => (printed += d));
  const ended = once(waiting, 'exit');
  await once(waiting.stderr, 'data');
  phone.send(JSON.stringify({ t: 'set', items: [{ id: 'src/cfg.ts#SIZE', value: 95 }] }));
  await sleep(300);
  assert.equal(printed, '', 'dragging alone does not end the wait');
  phone.send(JSON.stringify({ t: 'save' }));
  const late = setTimeout(() => waiting.kill(), 15000);
  assert.equal((await ended)[0], 0, 'wait ends at the save');
  clearTimeout(late);
  assert.match(printed, /src\/cfg\.ts:\d+ {2}SIZE {2}80 -> 95/);
  assert.match(readFileSync(join(root, 'src/cfg.ts'), 'utf8'), /SIZE = 95/);
  phone.close();

  step = 'worktree';
  const git = (...a) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.hooksPath=/dev/null', ...a], { stdio: 'pipe' });
  git('init', '-q');
  git('add', 'src', 'index.html', 'package.json', 'vite.config.js');
  git('commit', '-qm', 'x');
  git('worktree', 'add', '-q', '-b', 'trial', tree);
  symlinkSync(readlinkSync(join(root, 'node_modules')), join(tree, 'node_modules'), 'junction');
  const second = new URL(cli(tree, '--no-open').split('\n')[0]).origin;
  assert.notEqual(second, local, 'a worktree gets its own port');
  assert.equal((await fetch(`${second}/`)).status, 200);
  assert.equal(cli('ls').trim().split('\n').length, 2);
  const panel = await dial(`${second.replace('http', 'ws')}/__knobs/ws?role=panel`, second);
  panel.send(JSON.stringify({ t: 'set', items: [{ id: 'src/cfg.ts#SIZE', value: 50 }] }));
  panel.send(JSON.stringify({ t: 'save' }));
  await sleep(600);
  assert.match(readFileSync(join(tree, 'src/cfg.ts'), 'utf8'), /SIZE = 50/);
  assert.match(readFileSync(join(root, 'src/cfg.ts'), 'utf8'), /SIZE = 95/, 'the main checkout stays as it was');
  panel.close();
  console.log('all command line checks pass');
} catch (e) {
  console.error(`FAILED at "${step}": ${e.message}`);
  process.exitCode = 1;
} finally {
  cli('stop', '--all');
}
