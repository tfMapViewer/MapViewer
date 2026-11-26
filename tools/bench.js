#!/usr/bin/env node
// Frame-time benchmark for the map renderer: node tools/bench.js MAP_ID [x,y[,zoom]] [--drag]
// Loads the map into a fresh MapView in Chromium and pans at several zoom levels, reporting ms per frame.
import { chromium } from 'playwright-core';

const BASE = process.env.BASE || 'http://localhost:8091';
const args = process.argv.slice(2), drag = args.includes('--drag');
const [id, at = '-3446,14798'] = args.filter(a => a !== '--drag');
const [x, y, dragZoom = 1.65] = at.split(',').map(Number);
const b = await chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/chromium', args: ['--no-sandbox'] });
const p = await b.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: Number(process.env.DPR || 1) });
await p.addInitScript(() => { window.__tf3EnableBench = true; });
p.on('pageerror', e => console.log('pageerror', e.message));
await p.goto(BASE + '/m/' + id + (drag ? `#@${x},${y},${dragZoom}` : ''));
await p.waitForFunction(() => document.querySelector('#overlay').hidden && Boolean(window.__tf3Viewer?.view?.map), null, { timeout: 60000 });
const result = drag ? await measureDrag(p) : await p.evaluate(async ({ id, x, y }) => {
  const { MapView, decodeMap } = window.__tf3Viewer;
  const map = await decodeMap(new Uint8Array(await (await fetch(`/api/maps/${id}/data`)).arrayBuffer()));
  const old = document.querySelector('#map'), cv = document.createElement('canvas');
  cv.style.cssText = 'width:100%;height:100%;display:block';
  old.replaceWith(cv);
  const view = new MapView(cv);
  view.setMap(map);
  await new Promise(r => setTimeout(r, 2500)); // catalog + building shapes
  const out = {};
  for (const z of [0.012, 0.05, 0.2, 0.7, 1.65, 4]) {
    view.z = z; view.cx = x; view.cy = y; view.paint();
    const t0 = performance.now(), N = 40;
    for (let i = 0; i < N; i++) { view.cx = x + i * 30 / z; view.paint(); }
    view.ctx.getImageData(0, 0, 1, 1); // flush
    out['z=' + z] = +((performance.now() - t0) / N).toFixed(1);
  }
  return out;
}, { id, x, y });
console.log(JSON.stringify(result));
await b.close();

// Exercise the SPA's pointer handlers and raster cache on the live MapView instance,
// including boundary crossings. A pixel read flushes queued canvas work before timing each frame.
async function measureDrag(page) {
  await page.waitForTimeout(1000);
  await page.evaluate(() => {
    const { view } = window.__tf3Viewer;
    const paint = view.paint;
    window.dragTimes = [];
    view.paint = function () {
      const start = performance.now();
      paint.call(this);
      if (this.drag) {
        this.ctx.getImageData(0, 0, 1, 1);
        window.dragTimes.push(performance.now() - start);
      }
    };
  });
  const { x, y, width, height } = await page.locator('#map').boundingBox();
  const move = (u, v, steps) => page.mouse.move(x + u * width, y + v * height, { steps });
  await move(.5, .5, 1);
  await page.mouse.down();
  await move(.87, .61, 38);
  await move(.13, .36, 76);
  await move(.59, .55, 48);
  await page.mouse.up();
  return page.evaluate(() => {
    const times = window.dragTimes.sort((a, b) => a - b);
    if (!times.length) throw Error('No drag frames recorded');
    const percentile = p => +times[Math.floor(times.length * p)].toFixed(1);
    return { frames: times.length, dpr: devicePixelRatio, medianMs: percentile(.5), p95Ms: percentile(.95) };
  });
}
