#!/usr/bin/env node
// First-load report for the home page and a shared map, measured in a cold Chromium profile.
// Usage: BASE=http://localhost:8091 node tools/load-report.js MAP_ID [--rtt=40] [--json=out.json]
// Each page is loaded twice in a fresh profile: once cold, then again from the HTTP cache.
// - "wire": bytes actually transferred over the network (0 for cache hits, header bytes for 304).
// - "transferGzip": estimated over-the-wire bytes behind a gzip proxy (0 for cache hits, wire for 304).
// - "resourceGzip": gzip-equivalent size of all resources loaded by the page, including cache hits.
import { chromium } from 'playwright-core';
import { gzipSync } from 'node:zlib';
import { writeFile } from 'node:fs/promises';

const BASE = process.env.BASE || 'http://localhost:8091';
const args = process.argv.slice(2);
const option = name => args.find(a => a.startsWith(`--${name}=`))?.split('=')[1];
const MAP_ID = args.find(a => !a.startsWith('--'));
const RTT = Number(option('rtt') ?? 40), KBPS = Number(option('kbps') ?? 20000);

/** @param {string} url @param {(page: import('playwright-core').Page) => Promise<unknown>} ready */
async function measure(browser, url, ready) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: RTT, downloadThroughput: KBPS * 128, uploadThroughput: KBPS * 128,
  });
  const runs = [];
  for (const label of ['cold', 'warm']) {
    const requests = new Map();
    const pendingBodies = [];
    const onResponse = ({ requestId, response, type }) => {
      requests.set(requestId, {
        url: response.url,
        status: response.status,
        type,
        mime: response.mimeType,
        fromCache: Boolean(response.fromDiskCache || response.fromPrefetchCache || response.fromServiceWorker),
        wire: 0,
        body: 0,
        resourceGzip: 0,
        encoding: response.headers['content-encoding'] || response.headers['Content-Encoding'] || '',
      });
    };
    const onCached = ({ requestId }) => {
      const r = requests.get(requestId);
      if (r) r.fromCache = true;
    };
    const onFinished = ({ requestId, encodedDataLength }) => {
      const r = requests.get(requestId);
      if (r) r.wire = encodedDataLength;
    };
    cdp.on('Network.responseReceived', onResponse);
    cdp.on('Network.requestServedFromCache', onCached);
    cdp.on('Network.loadingFinished', onFinished);

    const bodyInfoByUrl = new Map();
    const onPlaywrightResponse = response => {
      const resUrl = response.url();
      if (!resUrl.startsWith(BASE)) return;
      const task = (async () => {
        try {
          const body = await response.body();
          const textual = /javascript|css|html|json|svg|text/.test(response.headers()['content-type'] || '');
          bodyInfoByUrl.set(resUrl, {
            body: body.length,
            gzip: textual ? gzipSync(body, { level: 6 }).length : body.length,
          });
        } catch {
          // 204/304/aborted responses have no body.
        }
      })();
      pendingBodies.push(task);
    };
    page.on('response', onPlaywrightResponse);

    const start = Date.now();
    if (label === 'cold') await page.goto(url); else await page.reload();
    await ready(page);
    const readyMs = Date.now() - start;
    await page.waitForLoadState('networkidle');
    await Promise.allSettled(pendingBodies);

    cdp.off('Network.responseReceived', onResponse);
    cdp.off('Network.requestServedFromCache', onCached);
    cdp.off('Network.loadingFinished', onFinished);
    page.off('response', onPlaywrightResponse);

    const list = [...requests.values()].filter(r => r.url.startsWith(BASE));
    for (const r of list) {
      const info = bodyInfoByUrl.get(r.url);
      r.body = info?.body ?? 0;
      if (r.status === 200 && r.wire === 0 && r.body > 0) r.fromCache = true;
      // Conditional 304 responses to fetch() surface in CDP as status 200 with only header bytes on the wire.
      r.revalidated = r.status === 304 || (!r.fromCache && !r.encoding && r.body > 0 && r.wire < r.body);
      r.resourceGzip = info ? info.gzip : r.wire;
      r.transferGzip = r.fromCache ? 0 : r.revalidated ? r.wire : r.resourceGzip;
    }
    const sum = (rows, key) => rows.reduce((n, r) => n + r[key], 0);
    const isScript = r => r.type === 'Script' || /javascript/.test(r.mime);
    const isMapData = r => /\/api\/maps\/[^/]+\/data/.test(r.url);
    runs.push({
      label,
      readyMs,
      requests: list.length,
      cacheHits: list.filter(r => r.fromCache).length,
      notModified: list.filter(r => r.revalidated).length,
      scripts: list.filter(isScript).length,
      wireKB: Math.round(sum(list, 'wire') / 1024),
      transferGzipKB: Math.round(sum(list, 'transferGzip') / 1024),
      resourceGzipKB: Math.round(sum(list, 'resourceGzip') / 1024),
      scriptWireKB: Math.round(sum(list.filter(isScript), 'wire') / 1024),
      scriptTransferGzipKB: Math.round(sum(list.filter(isScript), 'transferGzip') / 1024),
      scriptResourceGzipKB: Math.round(sum(list.filter(isScript), 'resourceGzip') / 1024),
      mapDataKB: Math.round(sum(list.filter(isMapData), 'wire') / 1024),
      files: list.map(r => ({
        path: new URL(r.url).pathname,
        status: r.status,
        fromCache: r.fromCache,
        wire: r.wire,
        transferGzip: r.transferGzip,
        resourceGzip: r.resourceGzip,
        encoding: r.encoding,
      })),
    });
  }
  await context.close();
  return runs;
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/chromium', args: ['--no-sandbox'] });
const report = { base: BASE, rttMs: RTT, kbps: KBPS, pages: {} };
report.pages.home = await measure(browser, BASE + '/', page => page.getByRole('heading', { name: '打开存档，查看整张地图' }).waitFor());
if (MAP_ID) {
  report.pages.shared = await measure(browser, `${BASE}/m/${MAP_ID}`, page => page.waitForFunction(() =>
    document.querySelector('#overlay').hidden && document.querySelector('#elevation-key').childElementCount > 0, null, { timeout: 120_000 }));
}
await browser.close();

for (const [name, runs] of Object.entries(report.pages)) {
  for (const r of runs) {
    console.log(`${name.padEnd(6)} ${r.label}: ready ${r.readyMs} ms · ${r.requests} requests (${r.cacheHits} cached, ${r.notModified} × 304, ${r.scripts} scripts) · ` +
      `wire ${r.wireKB} KB (scripts ${r.scriptWireKB} KB) · transfer-gzip ${r.transferGzipKB} KB (scripts ${r.scriptTransferGzipKB} KB) · ` +
      `resource-gzip ${r.resourceGzipKB} KB (scripts ${r.scriptResourceGzipKB} KB)` +
      (r.mapDataKB ? ` · map data ${r.mapDataKB} KB` : ''));
  }
}
const out = option('json');
if (out) await writeFile(out, JSON.stringify(report, null, 2));
