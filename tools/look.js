#!/usr/bin/env node
// Screenshots a published map at given spots: node tools/look.js MAP_ID name=x,y,zoom ... (BASE, OUT env vars)
import { chromium } from 'playwright-core';
const [id, ...views] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/chromium', args: ['--no-sandbox'] });
const p = await b.newPage({ viewport: { width: 1100, height: 800 } });
p.on('pageerror', e => console.log('pageerror', e.message)); p.on('console', m => m.type() === 'error' && console.log('console', m.text()));
for (const v of views) {
  const [name, at] = v.split('=');
  await p.goto(`${process.env.BASE || 'http://localhost:8091'}/m/${id}#@${at}`);
  await p.waitForFunction(() => document.querySelector('#overlay').hidden && document.querySelector('#elevation-key').childElementCount > 0, null, { timeout: 60000 });
  await p.waitForTimeout(1500);
  await p.locator('#viewer').screenshot({ path: `${process.env.OUT || '/tmp'}/look-${name}.png` });
}
await b.close();
