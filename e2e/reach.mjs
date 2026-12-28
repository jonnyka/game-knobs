// How many values change live in a real game: node e2e/reach.mjs <game>[?query]...
// Nudges a sample of loaded values through the panel link, counts what the page says, then puts them back.
// Never saves. KNOBS_HOME should point at a scratch folder.

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { WebSocket } from 'ws';
import { Index } from '../lib/index.mjs';
import { findGame } from '../lib/store.mjs';

const cli = (...a) => execFileSync(process.execPath, [fileURLToPath(new URL('../bin.mjs', import.meta.url)), ...a], { encoding: 'utf8' });
const browser = await chromium.launch({ headless: true, channel: 'chromium', args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio'] });
for (const arg of process.argv.slice(2)) {
  const [g, query = ''] = arg.split('?');
  const url = new URL(cli(g, '--no-open').trim().split('\n')[0]);
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.stack.split('\n').slice(0, 3).join(' ')));
  await page.goto(`${url.origin}/?knobs=0&${query}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(query ? 8000 : 4500);
  const files = new Set(await page.evaluate(() => [...__knobs.mods.keys()]));
  const { root, vite } = findGame(g);
  const all = [...new Index(root, vite).build().byId.values()].filter((e) => files.has(e.file) && (e.mode === 'path' || e.mode === 'formula'));
  const pick = all.filter((_, i) => i % Math.ceil(all.length / (process.env.TABLES ? 2500 : 500)) === 0);
  const ws = new WebSocket(`ws://${url.host}/__knobs/ws?role=panel&outside`, { origin: url.origin });
  await new Promise((ok) => ws.once('open', ok));
  let state;
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    if (m.t === 'state') state = m;
  });
  const nudge = (e) => (e.kind === 'bool' ? !e.value : e.kind === 'number' ? e.value * 1.01 + (e.value ? 0 : 0.01) : typeof e.value === 'number' ? (e.value ^ 1) : e.value.replace(/^#./, (c) => (c === '#1' ? '#2' : '#1')));
  ws.send(JSON.stringify({ t: 'set', items: pick.map((e) => ({ id: e.id, value: nudge(e) })) }));
  await page.waitForTimeout(1800);
  const tally = {};
  const why = {};
  for (const c of state.changed) {
    tally[c.state] = (tally[c.state] ?? 0) + 1;
    (why[c.state] ??= []).push(`${c.name} (${c.file})`);
  }
  if (process.env.TABLES) console.log(`   read again: ${state.changed.filter((c) => c.state === 'live' && c.name.includes('.')).map((c) => `${c.id}=${c.raw}`).join(' ')}`);
  const during = errors.length;
  ws.send(JSON.stringify({ t: 'resetAll' }));
  await page.waitForTimeout(500);
  console.log(`${g}: ${pick.length} of ${all.length} tried, ${JSON.stringify(tally)}, ${during} page errors`);
  for (const [k, v] of Object.entries(why)) console.log(`   ${k}: ${v.length}, e.g. ${v.filter((_, i) => i % Math.ceil(v.length / 6) === 0).join(' | ').slice(0, 420)}`);
  if (during) console.log(`   ${[...new Set(errors)].slice(0, 3).join(' | ').slice(0, 700)}`);
  ws.close();
  await page.close();
  cli('stop', g);
}
await browser.close();
