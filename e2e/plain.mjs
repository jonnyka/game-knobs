// Drives the panel against games without a build step, in a headless browser: node e2e/plain.mjs [shots dir]
// KNOBS_BROWSER=firefox or KNOBS_BROWSER=webkit picks another one.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as playwright from 'playwright';
import { copyGame } from '../test/copy.mjs';

const BIN = fileURLToPath(new URL('../bin.mjs', import.meta.url));
const [shots] = process.argv.slice(2);
if (shots) mkdirSync(shots, { recursive: true });

const browser = await playwright[process.env.KNOBS_BROWSER ?? 'chromium'].launch({ headless: true });

const play = async (name, port, steps) => {
  const { root, home } = copyGame(name, port);
  const cli = (...a) => execFileSync(process.execPath, [BIN, ...a], { encoding: 'utf8', env: { ...process.env, KNOBS_HOME: home } });
  const page = await browser.newPage({ viewport: { width: 1200, height: 640 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  try {
    await page.goto(cli(root, '--no-open').trim().split('\n')[0]);
    const until = async (f, what) => {
      for (let i = 0; i < 60; i++) {
        if (await page.evaluate(f).catch(() => false)) return; // the page may be reloading
        await page.waitForTimeout(50);
      }
      assert.fail(`${what} ${JSON.stringify(await page.evaluate(() => window.seen))}`);
    };
    const panel = page.frameLocator('iframe[title="Knobs"]');
    const set = async (value, v) => {
      await panel.locator('#q').fill(value.replace(/~\d+$/, ''));
      const box = panel.locator(`.row[data-name="${value}"] .num`);
      await box.fill(String(v));
      await box.press('Enter');
    };
    await steps({ page, panel, set, until, read: (f) => readFileSync(join(root, f), 'utf8'), write: (f, t) => writeFileSync(join(root, f), t) });
    if (shots) await page.screenshot({ path: join(shots, `plain-${name}.png`) });
    assert.deepEqual(errors, []);
    console.log(`${name}: pass`);
  } catch (e) {
    console.error(`${name}: FAILED ${e.message} ${errors.join(' | ')}`);
    process.exitCode = 1;
  } finally {
    cli('stop', root);
    await page.close();
  }
};

const all = [
  play('modules', 4840, async ({ page, panel, set, until, read, write }) => {
    await until(() => window.seen?.twice === 6 && window.seen.level === 4, 'the import map and the level file load');
    await set('SPEED', 8);
    await until(() => window.seen.speed === 8 && window.seen.twice === 16, 'an exported constant changes live');
    await set('LOOK.size', 90);
    await until(() => window.seen.size === 90, 'a table value changes live');
    await panel.locator('#save').click();
    await panel.getByText('Saved 2 values').waitFor();
    assert.match(read('js/cfg.js'), /SPEED = 8;[\s\S]*size: 90/);
    write('js/cfg.js', read('js/cfg.js').replace('size: 90', 'size: 55'));
    await panel.getByText('Code changed on disk: cfg.js').waitFor({ timeout: 15000 });
    await panel.locator('#alert button').click();
    await page.waitForTimeout(300);
    await until(() => window.seen?.size === 55, 'the reload shows the edit');
  }),
  play('classic', 4850, async ({ panel, set, until, read }) => {
    await until(() => window.seen?.extra === 5, 'a dynamic import works in a classic script');
    await set('SPEED', 9);
    await until(() => window.seen.speed === 9, 'a constant from another script changes live');
    await panel.locator('#save').click();
    await panel.getByText('Saved 1 value').waitFor();
    assert.match(read('config.js'), /const SPEED = 9; \/\/ pixels per frame/);
  }),
  play('single', 4860, async ({ page, panel, set, until, read }) => {
    await until(() => window.seen?.price === '$25', 'the page runs');
    await set('SPEED', 7);
    await set('TALL', 120);
    await until(() => window.seen.speed === 7 && window.seen.tall === 120, 'values from two inline scripts change live');
    await set('price.gold~0', 40);
    await panel.locator('.row[data-name="price.gold~0"]').getByText('Shows after a reload').waitFor();
    await panel.locator('#reload').click();
    await page.waitForTimeout(300);
    await until(() => window.seen?.price === '$40' && window.seen.speed === 7, 'unsaved values survive the reload');
    await panel.locator('#save').click();
    await panel.getByText('Saved 3 values').waitFor();
    assert.match(read('index.html'), /SPEED = 7;[\s\S]*TALL = 120;[\s\S]*gold = 40;/);
  }),
];
await Promise.all(all);
await browser.close();
