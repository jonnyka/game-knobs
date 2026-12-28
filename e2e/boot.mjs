// Boots real games under knobs and reports page errors: node e2e/boot.mjs <shots dir> <game>...
// Reads only. KNOBS_HOME should point at a scratch folder.

import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const [shots, ...games] = process.argv.slice(2);
const cli = (...a) => execFileSync(process.execPath, [fileURLToPath(new URL('../bin.mjs', import.meta.url)), ...a], { encoding: 'utf8' });
const browser = await chromium.launch({ headless: true, channel: 'chromium', args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--enable-unsafe-webgpu'] });
for (const g of games) {
  const t = Date.now();
  try {
    const url = cli(g, '--no-open').trim().split('\n')[0];
    const up = Date.now() - t;
    const page = await browser.newPage({ viewport: { width: 1440, height: 810 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(`page: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(9000);
    const n = await page.evaluate(() => globalThis.__knobs?.mods.size);
    const count = await page.frameLocator('iframe[title="Knobs"]').locator('#q').getAttribute('placeholder').catch(() => 'no panel');
    await page.screenshot({ path: join(shots, `boot-${g.replaceAll('/', '_')}.png`) });
    console.log(`${g}: server ${up} ms, ${n} modules, "${count}", ${errors.length} errors${errors.length ? `\n   ${[...new Set(errors)].slice(0, 4).map((e) => e.slice(0, 200)).join('\n   ')}` : ''}`);
    await page.close();
  } catch (e) {
    console.log(`${g}: FAILED ${e.message.slice(0, 600)}`);
  }
  try {
    cli('stop', g);
  } catch {}
}
await browser.close();
