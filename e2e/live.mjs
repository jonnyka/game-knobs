// Drives the panel against a small game in a headless browser: node e2e/live.mjs [shots dir]
// The fixture is copied first, so saves never touch the original.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { copyGame } from '../test/copy.mjs';

const [shots = join(tmpdir(), 'knobs-shots')] = process.argv.slice(2);
const { root, home } = copyGame('vite', 4700);
process.env.KNOBS_HOME = home;
mkdirSync(shots, { recursive: true });

const cli = (...a) => execFileSync(process.execPath, [fileURLToPath(new URL('../bin.mjs', import.meta.url)), ...a], { encoding: 'utf8' });

cli('board', root, 'Box', 'SIZE:20..200=edge of the box', 'LOOK.box', 'main.ts#draw.wobble');
const url = cli(root, '--no-open').trim().split('\n')[0];
const browser = await chromium.launch({ headless: true });
let step = 'start';
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(url);
  const seen = () => page.evaluate(() => window.seen).catch(() => undefined); // the page may be reloading
  const until = async (f, what) => {
    for (let i = 0; i < 60; i++) {
      const now = await seen();
      if (now && f(now)) return;
      await page.waitForTimeout(50);
    }
    assert.fail(`${step}: ${what} ${JSON.stringify(await seen())}`);
  };
  const panel = page.frameLocator('iframe[title="Knobs"]');
  const row = (name) => panel.locator(`.row[data-name="${name}"]`);
  const type = async (name, v) => {
    await row(name).locator('.num').fill(String(v));
    await row(name).locator('.num').press('Enter');
  };
  const find = (q) => panel.locator('#q').fill(q);
  const source = (f) => readFileSync(join(root, 'src', f), 'utf8');

  step = 'board';
  await row('SIZE').waitFor();
  await page.screenshot({ path: join(shots, 'knobs-1-board.png') });
  await type('SIZE', 150);
  await until((s) => s.size === 150 && s.half === 75, 'a constant and the sum built on it change live');
  await row('LOOK.box').locator('.num').fill('#33cc66');
  await row('LOOK.box').locator('.num').press('Enter');
  await until((s) => s.box === '#33cc66', 'a colour in an object changes live');

  step = 'slider';
  const bar = await row('SIZE').locator('input[type=range]').boundingBox();
  await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2);
  await page.mouse.down();
  await page.mouse.move(bar.x + bar.width / 4, bar.y + bar.height / 2, { steps: 8 });
  await page.mouse.up();
  await until((s) => s.size > 50 && s.size < 90 && s.half === s.size / 2, 'dragging moves the value');
  await page.waitForTimeout(300);
  const dragged = (await seen()).size;

  step = 'three';
  await find('LOOK.glow');
  await row('LOOK.glow(0)').locator('.num').fill('#abcdef');
  await row('LOOK.glow(0)').locator('.num').press('Enter');
  await until((s) => s.glow === 'abcdef', 'a THREE.Color changes live');
  await find('MAT');
  await type('MAT(0).roughness', 0.9);
  await until((s) => s.rough === 0.9, 'a material number changes live');
  await find('SHOWN');
  await row('SHOWN').locator('.switch').click();
  await until((s) => s.shown === false, 'an on/off value changes live');
  await find('LOUD');
  await type('LOUD~0', 8.6);
  await until((s) => s.loud === 9, 'a Math sum is worked out again');

  step = 'needs reload';
  await find('PARSED');
  await row('PARSED(0)').locator('.num').fill('#0a0b0f');
  await row('PARSED(0)').locator('.num').press('Enter');
  await row('PARSED(0)').getByText('Shows after a reload').waitFor();
  const old = (await seen()).parsed;
  await panel.locator('#reload').click();
  await until((s) => s && s.parsed !== old && s.parsed === 0x0a0b0f && s.size === dragged && s.shown === false, 'unsaved values survive a reload');

  step = 'the game breaks';
  await find('POOL');
  await type('POOL', 5);
  await panel.getByText('The game broke after you changed POOL').waitFor();
  await panel.getByRole('button', { name: 'Put it back' }).click();
  await until((s) => s.pool === 3, 'one click puts it back');
  await page.waitForTimeout(300);
  errors.length = 0;

  step = 'read later';
  await find('LOOK.later');
  await type('LOOK.later', 9);
  await row('LOOK.later').getByText('The game has not read this').waitFor();
  await page.mouse.click(200, 400);
  await page.keyboard.press('b');
  await until((s) => s.later === 9, 'the next read gets the new value');
  await row('LOOK.later').getByText('The game has not read this').waitFor({ state: 'hidden' });
  await find('ATLOAD');
  await type('ATLOAD', 4);
  await row('ATLOAD').getByText('Shows after a reload').waitFor();

  step = 'inline';
  await find('main.ts:19');
  await type('draw.wobble~0', 0.6);
  await until((s) => s.wobble === 0.6, 'a number inside a function on a board is live');

  step = 'compare';
  await find('');
  const c = await panel.locator('#compare').boundingBox();
  await page.mouse.move(c.x + 10, c.y + 10);
  await page.mouse.down();
  await until((s) => s.size === 80 && s.box === '#ff8800' && s.wobble === 0.25, 'holding shows the old values');
  await page.mouse.up();
  await until((s) => s.size === dragged && s.box === '#33cc66', 'letting go brings the new ones back');
  await page.screenshot({ path: join(shots, 'knobs-2-changed.png') });

  step = 'focus';
  const before = await seen();
  await find('box');
  assert.equal((await seen()).keys, before.keys, 'typing in the panel does not reach the game');
  assert.equal((await seen()).blurs, 0, 'the game never sees a blur');
  await page.mouse.click(200, 400);
  await page.keyboard.press('a');
  await until((s) => s.keys === before.keys + 1, 'a click on the game gives it the keyboard back');
  await find('');

  step = 'someone else edits';
  const frames = (await seen()).frames;
  writeFileSync(join(root, 'src/cfg.ts'), source('cfg.ts').replace('roughness: 0.4', 'roughness: 0.5').replace("import * as THREE", "// moved\nimport * as THREE"));
  await panel.getByText('Code changed on disk: cfg.ts').waitFor();
  assert.ok((await seen()).frames > frames, 'the running game is not reloaded');
  await panel.getByText('Source is now 0.5').waitFor();
  await panel.locator('#save').click();
  await panel.getByText('The source changed since').waitFor();
  assert.match(source('cfg.ts'), /roughness: 0\.5/);
  assert.match(source('cfg.ts'), new RegExp(`SIZE = ${dragged};`));
  assert.match(source('cfg.ts'), /box: '#33cc66'/);
  assert.match(source('cfg.ts'), /glow: new THREE\.Color\(0xabcdef\)/);
  assert.match(source('cfg.ts'), /SHOWN = false/);
  assert.match(source('main.ts'), /wobble = 0\.6;/);
  await page.screenshot({ path: join(shots, 'knobs-3-refused.png') });

  step = 'keep mine';
  await panel.getByText('Keep mine').click();
  await panel.locator('#save').click();
  await panel.getByText('Saved 1 value to the source').waitFor();
  assert.match(source('cfg.ts'), /roughness: 0\.9/);
  assert.ok((await seen()).frames > frames, 'saving does not reload the game');
  await panel.getByRole('button', { name: 'Undo' }).click();
  await panel.getByText('Put 1 value back').waitFor();
  assert.match(source('cfg.ts'), /roughness: 0\.5/);

  step = 'scale';
  await find('LOOK.pos');
  await row('LOOK.pos.1').waitFor();
  await panel.locator('.scale input').fill('200');
  await until((s) => s.x === 200, 'scale all doubles the list');
  await row('LOOK.pos.0').getByRole('button', { name: 'Back to the source value' }).click();
  await until((s) => s.x === 100, 'one value goes back');

  step = 'second window';
  const other = await browser.newPage({ viewport: { width: 460, height: 800 } });
  await other.goto(url.replace('?knobs', '__knobs/'));
  await other.locator('.row').first().waitFor();
  await other.locator('#q').fill('LOOK.pos.0');
  const far = other.locator('.row[data-name="LOOK.pos.0"]').locator('.num');
  await far.fill('333');
  await far.press('Enter');
  await until((s) => s.x === 333, 'a panel in another window drives the game');
  await other.screenshot({ path: join(shots, 'knobs-4-window.png') });

  step = 'new board while running';
  cli('board', root, 'Late', 'LOOK.pos');
  await find('');
  await panel.locator('h2 select').waitFor();
  await row('LOOK.pos.1').waitFor();

  assert.deepEqual(errors, []);
  assert.match(cli('saved', root, '3'), /src\/cfg\.ts:\d+ {2}SIZE {2}80 -> /);
  console.log('all live checks pass');
} catch (e) {
  console.error(`FAILED at "${step}": ${e.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  cli('stop', root);
}
