// Linux/Chromium: node tools/bench-save.js SAVE.sav [built checkout]
// Measures one cold local open in a normal, temporary browser profile.
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';

const [save, checkout = '.'] = process.argv.slice(2);
if (!save || process.platform !== 'linux') throw Error('Usage on Linux: node tools/bench-save.js SAVE.sav [built checkout]');
const dir = await mkdtemp(join(tmpdir(), 'tf3-save-bench-'));
process.env.DATA_DIR = dir;
const {server} = await import(pathToFileURL(resolve(checkout, 'server/server.js')));
let browser;
try {
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  browser = await chromium.launchPersistentContext(join(dir, 'profile'), {
    executablePath: process.env.CHROMIUM || '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-features=SpareRendererForSitePerProcess'],
  });
  const page = await browser.newPage();
  const cdp = await browser.browser().newBrowserCDPSession();
  await page.addInitScript(() => {
    window.__tf3SaveBench = {};
    document.addEventListener('change', event => {
      if (event.target.id === 'file') window.openStarted = performance.now();
    }, true);
  });
  await page.goto('http://127.0.0.1:' + server.address().port);
  const picker = page.waitForEvent('filechooser');
  await page.getByRole('button', {name:/打开本地存档/}).click();
  await (await picker).setFiles(save);
  let peakRendererKiB = 0;
  const deadline = Date.now() + 10 * 60_000;
  for (;;) {
    // VmHWM includes the renderer's Worker and Wasm memory. Exclude browser/GPU processes.
    const {processInfo} = await cdp.send('SystemInfo.getProcessInfo');
    for (const {type, id} of processInfo) {
      if (type !== 'renderer') continue;
      const status = await readFile('/proc/' + id + '/status', 'utf8').catch(e => {
        if (e.code !== 'ENOENT') throw e;
        return '';
      });
      peakRendererKiB = Math.max(peakRendererKiB, Number(status.match(/VmHWM:\s*(\d+)/)?.[1]) || 0);
    }
    const result = await page.evaluate(async () => {
      const bench = window.__tf3Bench;
      if (bench?.error) throw Error(bench.error);
      if (!bench || !history.state?.snapshot || document.querySelector('#viewer-controls').inert ||
          document.querySelector('#publish').hidden) return;
      const readyMs = performance.now() - window.openStarted;
      const map = JSON.parse(await history.state.snapshot.features.text());
      return {sourceSha256:map.sourceSha256, lines:map.routes?.lines.length, readyMs, pageTimeOriginMs:performance.timeOrigin, selectionMs:window.openStarted, bench};
    });
    if (result) {
      assert(peakRendererKiB > 0);
      console.log(JSON.stringify({...result, peakRendererKiB}, null, 2));
      break;
    }
    if (Date.now() >= deadline) throw Error('Timed out waiting for the map');
    await page.waitForTimeout(180);
  }
} finally {
  try { await browser?.close(); } finally {
    await new Promise(ok => server.close(ok));
    await rm(dir, {recursive:true, force:true});
  }
}
