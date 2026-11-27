import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const CHROMIUM = process.env.CHROMIUM || '/usr/bin/chromium';
const built = existsSync(new URL('../dist/client/index.html', import.meta.url));
const skipReason = !existsSync(CHROMIUM) ? 'chromium missing' : !built ? 'client not built' : false;

let base, server, dir, browser;

before(async () => {
  if (skipReason) return;
  dir = await mkdtemp(join(tmpdir(), 'tf3-lazy-'));
  process.env.DATA_DIR = dir;
  ({ server } = await import('../server/server.js'));
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  base = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ executablePath: CHROMIUM, args: ['--no-sandbox'] });
});

after(async () => {
  if (browser) await browser.close();
  if (server) server.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

function fakeSave(name) {
  return { name, mimeType: 'application/octet-stream', buffer: Buffer.alloc(32) };
}

function minimalValidSave(name) {
  const list = 256;
  const q = list + 32 + 2 * 12;
  const buffer = Buffer.alloc(q + 2 * 8454);
  buffer.writeUInt32LE(0x2a2a6674, 0);
  buffer.writeUInt32LE(604, 4);
  for (const at of [list - 8, list - 4, q - 28, q - 4]) buffer.writeUInt32LE(2, at);
  buffer.writeUInt32LE(1, list + 12);
  for (const at of [q, q + 8454]) buffer.writeUInt32LE(4225, at);
  return { name, mimeType: 'application/octet-stream', buffer };
}

test('navigating away while viewer chunk is loading cancels pending open and stale errors', { skip: skipReason }, async () => {
  // Case 1: chunk eventually resolves after user navigated to /community
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    let release;
    const held = new Promise(resolve => { release = resolve; });
    await page.route('**/bundle/viewer-page-*.js', async route => {
      await held;
      await route.continue();
    });
    await page.goto(base + '/');
    await page.setInputFiles('#file', fakeSave('first.sav'));
    await page.waitForSelector('#overlay:not([hidden])');
    assert.equal(await page.textContent('#ov-source'), 'first.sav');
    assert.equal(await page.textContent('#ov-text'), '正在准备地图查看器');
    await page.getByRole('link', { name: '社区地图' }).click();
    await page.waitForURL(base + '/community');
    release();
    await page.waitForTimeout(400);
    assert.equal(new URL(page.url()).pathname, '/community');
    assert.equal(await page.locator('#community').isVisible(), true);
    assert.equal(await page.locator('#viewer').isVisible(), false);
    await context.close();
  }

  // Case 2: chunk fails after user navigated away — no stale error overlay or toast
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    let release;
    const held = new Promise(resolve => { release = resolve; });
    await page.route('**/bundle/viewer-page-*.js', async route => {
      await held;
      await route.fulfill({ status: 500, contentType: 'text/plain', body: 'boom' });
    });
    await page.goto(base + '/');
    await page.setInputFiles('#file', fakeSave('broken.sav'));
    await page.waitForSelector('#overlay:not([hidden])');
    await page.getByRole('link', { name: '社区地图' }).click();
    await page.waitForURL(base + '/community');
    release();
    await page.waitForTimeout(300);
    assert.equal(new URL(page.url()).pathname, '/community');
    assert.equal(await page.locator('#viewer').isVisible(), false);
    assert.equal(await page.locator('#toast').isVisible(), false);
    await context.close();
  }

  // Case 3: chunk fails while user waits on openFile from home — persistent error overlay with reload action
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.route('**/bundle/viewer-page-*.js', route => route.fulfill({ status: 500, contentType: 'text/plain', body: 'boom' }));
    await page.goto(base + '/');
    await page.setInputFiles('#file', fakeSave('offline.sav'));
    await page.waitForSelector('.ovbox.err');
    assert.equal(await page.textContent('#ov-source'), 'offline.sav');
    assert.equal(await page.textContent('#ov-retry'), '刷新页面');
    assert.equal(await page.locator('#ov-actions [data-open-save]').isVisible(), false);
    await context.close();
  }
});

test('selecting two saves before viewer chunk loads opens only the latest file without confirm', { skip: skipReason }, async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  let dialogs = 0;
  page.on('dialog', async d => { dialogs++; await d.dismiss(); });
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/bundle/viewer-page-*.js', async route => {
    await held;
    await route.continue();
  });
  await page.goto(base + '/');
  await page.setInputFiles('#file', fakeSave('first.sav'));
  await page.setInputFiles('#file', fakeSave('second.sav'));
  release();
  await page.waitForURL(base + '/local');
  await page.waitForFunction(() => document.querySelector('#v-title').textContent === 'second.sav');
  await page.waitForTimeout(300);
  assert.equal(await page.textContent('#v-title'), 'second.sav');
  assert.equal(dialogs, 0);
  await context.close();
});

test('selecting a local save while a shared page viewer chunk fails exposes retry actions and keeps window clean', { skip: skipReason }, async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  let release;
  let failOnce = true;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/bundle/viewer-page-*.js', async route => {
    if (failOnce) {
      failOnce = false;
      await held;
      await route.fulfill({ status: 500, contentType: 'text/plain', body: 'boom' });
      return;
    }
    await route.continue();
  });

  await page.goto(base + '/m/zzzzzzzzzz');
  await page.waitForSelector('#overlay:not([hidden])');
  await page.setInputFiles('#file', fakeSave('local-during-shared.sav'));
  assert.equal(await page.textContent('#ov-source'), 'local-during-shared.sav');
  assert.equal(await page.textContent('#ov-text'), '正在准备地图查看器');
  release();
  await page.waitForSelector('.ovbox.err');
  assert.equal(await page.locator('#ov-actions').isVisible(), true);
  assert.equal(await page.locator('#ov-retry').isVisible(), true);
  assert.equal(await page.textContent('#ov-retry'), '刷新页面');
  assert.equal(await page.locator('#ov-actions [data-open-save]').isVisible(), false);
  assert.equal(await page.textContent('#ov-source'), 'local-during-shared.sav');

  // Clicking retry reloads the shared route and resolves cleanly (404 invalid link page), without exposing __tf3Viewer.
  await page.click('#ov-retry');
  await page.waitForSelector('#error:not([hidden])');
  assert.equal(await page.evaluate(() => '__tf3Viewer' in window), false);
  await context.close();
});

test('shared map fetch error hides choose-save button and keeps retry label', { skip: skipReason }, async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.route('**/api/maps/zzzzzzzzzz', route => route.fulfill({
    status: 500,
    contentType: 'application/json',
    body: JSON.stringify({ error: '服务暂时不可用' }),
  }));
  await page.goto(base + '/m/zzzzzzzzzz');
  await page.waitForSelector('.ovbox.err');
  assert.equal(await page.locator('#ov-actions').isVisible(), true);
  assert.equal(await page.locator('#ov-actions [data-open-save]').isVisible(), false);
  assert.equal(await page.textContent('#ov-retry'), '重试');
  await context.close();
});

test('save-loader chunk failure recovers via reload while bad-save errors keep in-place retry', { skip: skipReason }, async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  let saveLoaderRequests = 0;
  await page.route('**/bundle/save-loader-*.js', async route => {
    saveLoaderRequests++;
    if (saveLoaderRequests === 1) {
      await route.fulfill({ status: 503, contentType: 'text/plain', body: 'unavailable' });
      return;
    }
    await route.continue();
  });

  await page.goto(base + '/');
  await page.setInputFiles('#file', fakeSave('recover.sav'));
  await page.waitForSelector('.ovbox.err');
  assert.equal(saveLoaderRequests, 1);
  assert.equal(await page.textContent('#ov-source'), 'recover.sav');
  assert.equal(await page.textContent('#ov-retry'), '刷新页面');
  assert.equal(await page.locator('#ov-actions [data-open-save]').isVisible(), false);

  // Clicking reload clears the browser's failed ES-module cache and returns cleanly to home.
  await Promise.all([page.waitForLoadState('load'), page.click('#ov-retry')]);
  await page.waitForSelector('#home:not([hidden])');

  // After recovery, selecting a corrupt/too-small save fetches save-loader, runs the worker, and keeps in-place retry.
  await page.setInputFiles('#file', fakeSave('recover.sav'));
  await page.waitForSelector('.ovbox.err');
  assert.equal(saveLoaderRequests, 2);
  assert.match(await page.textContent('#ov-text'), /读取失败：/);
  assert.equal(await page.textContent('#ov-retry'), '重试');
  assert.equal(await page.locator('#ov-actions [data-open-save]').isVisible(), true);

  // Clicking in-place retry on a bad save re-runs local parsing without reloading the page.
  await page.evaluate(() => { window.__stayOnPage = true; });
  await page.click('#ov-retry');
  await page.waitForSelector('.ovbox.err');
  assert.equal(await page.evaluate(() => window.__stayOnPage), true);
  assert.equal(await page.textContent('#ov-retry'), '重试');
  await context.close();
});

test('dismissing replace confirmation after reloading /local keeps restored map interactive', { skip: skipReason }, async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(base + '/');
  await page.setInputFiles('#file', minimalValidSave('restored.sav'));
  await page.waitForURL(base + '/local');
  await page.waitForSelector('#overlay', { state: 'hidden' });
  await page.waitForFunction(() => Boolean(history.state?.snapshot));

  // Reload /local so viewer is restored from history.state.snapshot without loading save-loader yet.
  await page.reload();
  await page.waitForSelector('#overlay', { state: 'hidden' });
  await page.waitForFunction(() => document.querySelector('#v-title')?.textContent === 'restored.sav');

  // Selecting another save and dismissing the confirm must leave the restored map untouched and interactive.
  const dismissed = page.waitForEvent('dialog').then(async dialog => {
    assert.equal(dialog.type(), 'confirm');
    await dialog.dismiss();
  });
  await Promise.all([dismissed, page.setInputFiles('#file', minimalValidSave('other.sav'))]);
  assert.equal(await page.textContent('#v-title'), 'restored.sav');
  assert.equal(await page.locator('#overlay').isVisible(), false);
  assert.equal(await page.locator('#publish').isVisible(), true);
  assert.equal(await page.evaluate(() => document.querySelector('#viewer-controls').inert), false);
  await page.click('#export summary');
  assert.equal(await page.locator('#export-form').isVisible(), true);
  await context.close();
});

test('synchronous Worker constructor or postMessage failure surfaces actionable error without pageerror', { skip: skipReason }, async () => {
  // Case 1: Worker constructor throws SecurityError (both cold and with save-loader already cached)
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', err => pageErrors.push(err));
    await page.addInitScript(() => {
      window.Worker = class BlockedWorker {
        constructor() {
          throw new DOMException('Blocked by security policy', 'SecurityError');
        }
      };
    });

    await page.goto(base + '/');
    await page.setInputFiles('#file', minimalValidSave('blocked-1.sav'));
    await page.waitForSelector('.ovbox.err');
    assert.equal(await page.textContent('#ov-source'), 'blocked-1.sav');
    assert.match(await page.textContent('#ov-text'), /读取失败：/);
    assert.equal(await page.locator('#ov-retry').isVisible(), true);
    assert.equal(await page.locator('#ov-actions [data-open-save]').isVisible(), true);

    // Second open (save-loader already cached) must also fail cleanly without uncaught pageerror.
    await page.setInputFiles('#file', minimalValidSave('blocked-2.sav'));
    await page.waitForFunction(() => document.querySelector('#ov-source')?.textContent === 'blocked-2.sav');
    await page.waitForSelector('.ovbox.err');
    assert.equal(await page.locator('#ov-retry').isVisible(), true);
    assert.equal(pageErrors.length, 0, `unexpected pageerrors: ${pageErrors.map(e => e.message).join('; ')}`);
    await context.close();
  }

  // Case 2: worker.postMessage throws synchronously and terminates the created worker
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', err => pageErrors.push(err));
    await page.addInitScript(() => {
      window.__terminated = 0;
      window.Worker = class FailingPostMessageWorker {
        postMessage() { throw new Error('DataCloneError'); }
        terminate() { window.__terminated++; }
      };
    });

    await page.goto(base + '/');
    await page.setInputFiles('#file', minimalValidSave('clone-fail.sav'));
    await page.waitForSelector('.ovbox.err');
    assert.equal(await page.locator('#ov-retry').isVisible(), true);
    assert.equal(await page.evaluate(() => window.__terminated), 1);
    assert.equal(pageErrors.length, 0, `unexpected pageerrors: ${pageErrors.map(e => e.message).join('; ')}`);
    await context.close();
  }
});

test('rapid replacements coalesce main-thread temp sweeps and recover from sweep errors', { skip: skipReason }, async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.addInitScript(() => {
      window.workerCount = 0;
      window.sweeps = [];
      window.failNextSweep = false;
      window.lastWorker = null;
      window.Worker = class {
        constructor() { window.workerCount++; window.lastWorker = this; }
        postMessage() {}
        terminate() {}
      };
      navigator.locks.request = (_name, cb) => cb();
      navigator.storage.getDirectory = async () => ({
        async getDirectoryHandle() {
          return {
            async *keys() {
              await new Promise((resolve, reject) => window.sweeps.push({ resolve, reject }));
            },
            async removeEntry() {},
          };
        },
      });
    });
    page.on('dialog', dialog => dialog.accept());
    await page.goto(base);
    await page.setInputFiles('#file', fakeSave('1.sav'));
    await page.setInputFiles('#file', fakeSave('2.sav'));
    await page.waitForFunction(() => window.sweeps.length === 1);
    await page.setInputFiles('#file', fakeSave('3.sav'));
    await page.setInputFiles('#file', fakeSave('4.sav'));
    await page.waitForTimeout(350);
    assert.equal(await page.evaluate(() => window.sweeps.length), 1);
    assert.equal(await page.evaluate(() => window.workerCount), 4);
    // Even if the active sweep throws, retries and the queued resweep must still run.
    await page.evaluate(() => window.sweeps[0].reject(new Error('storage busy')));
    await page.waitForFunction(() => window.sweeps.length === 2);
    await page.evaluate(() => window.sweeps[1].resolve());
    await page.waitForFunction(() => window.sweeps.length === 3);
    await page.evaluate(() => window.sweeps[2].resolve());
    await page.waitForTimeout(350);
    assert.equal(await page.evaluate(() => window.sweeps.length), 3);
    // Single terminal error with needsSweep retries after a transient sweep failure.
    await page.evaluate(() => window.lastWorker.onmessage({ data: { type: 'error', error: 'boom', needsSweep: true } }));
    await page.waitForFunction(() => window.sweeps.length === 4);
    await page.evaluate(() => window.sweeps[3].reject(new Error('transient error')));
    await page.waitForFunction(() => window.sweeps.length === 5);
    await page.evaluate(() => window.sweeps[4].resolve());
    await page.waitForTimeout(350);
    assert.equal(await page.evaluate(() => window.sweeps.length), 5);
    assert.equal(await page.evaluate(() => window.workerCount), 4);
    assert.equal(await page.evaluate(() => '__tf3Bench' in window), false);
  } finally { await context.close(); }
});

test('home save instructions and community navigation work without JavaScript', { skip: skipReason }, async () => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const db = new DatabaseSync(join(dir, 'app.db'));
  try {
    db.prepare('INSERT INTO maps (id, title, owner_hash, created_at, bytes, stats) VALUES (?, ?, ?, 1, 0, ?)').run(
      'NoJsMap123', '山城铁路', '', JSON.stringify({ cities: 2, industries: 4 }),
    );
    const page = await context.newPage();
    await page.goto(base);
    assert.ok(await page.getByRole('heading', { name: '打开存档，查看整张地图' }).isVisible());
    await page.getByText('在哪里找存档？', { exact: true }).click();
    assert.ok(await page.getByText('userdata/账号编号/3493540/local/save', { exact: true }).isVisible());
    await page.getByRole('link', { name: '社区地图', exact: true }).click();
    assert.ok(await page.getByRole('heading', { name: '社区地图' }).isVisible());
    await page.getByRole('link', { name: '山城铁路' }).click();
    assert.ok(await page.getByRole('heading', { name: '山城铁路' }).isVisible());
    assert.ok(await page.getByText('山城铁路有 2 座城市、4 处产业。').isVisible());
  } finally {
    db.prepare('DELETE FROM maps WHERE id = ?').run('NoJsMap123');
    db.close();
    await context.close();
  }
});

test('community pagination keeps 404s, links and sort consistent after startup and refresh', { skip: skipReason }, async () => {
  const context = await browser.newContext();
  const db = new DatabaseSync(join(dir, 'app.db'));
  try {
    const insert = db.prepare('INSERT INTO maps (id, title, owner_hash, created_at, up, bytes, stats) VALUES (?, ?, ?, ?, ?, 0, ?)');
    for (let i = 0; i < 25; i++) {
      insert.run('Paging' + String(i).padStart(4, '0'), '分页 ' + i, '', Date.now() - 100000 + i, 25 - i, '{}');
    }
    const page = await context.newPage();
    for (const value of ['abc', '9999999999']) {
      const response = await page.goto(base + '/community?page=' + value);
      assert.equal(response.status(), 404);
      await page.locator('#error:not([hidden])').waitFor();
      assert.equal(await page.locator('#community').isVisible(), false);
    }
    await page.goto(base + '/community?page=2');
    await page.locator('#board .card').first().waitFor();
    assert.equal(await page.locator('#board h3').first().textContent(), '分页 0');
    await page.getByRole('link', { name: '上一页' }).click();
    await page.waitForURL(base + '/community');
    await page.locator('#board-more').scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelectorAll('#board .card').length === 25);
    assert.equal(await page.locator('#board h3').last().textContent(), '分页 0');
    await page.getByRole('button', { name: '热门' }).click();
    await page.waitForURL(base + '/community?sort=hot');
    await page.reload();
    await page.locator('#board .card').first().waitFor();
    assert.equal(await page.locator('#board h3').first().textContent(), '分页 0');
    assert.equal(await page.title(), '社区地图 · 热门 · 狂热运输3存档查看器');
    assert.equal(await page.getByRole('button', { name: '热门' }).getAttribute('aria-pressed'), 'true');
    await page.goto(base + '/community?sort=hot&page=2');
    await page.reload();
    await page.locator('#board .card').first().waitFor();
    assert.equal(await page.title(), '社区地图 · 热门 · 第2页 · 狂热运输3存档查看器');
    assert.equal(await page.locator('#board h3').first().textContent(), '分页 24');
    assert.equal(await page.getByRole('link', { name: '上一页' }).getAttribute('href'), '/community?sort=hot');
  } finally {
    db.prepare("DELETE FROM maps WHERE id GLOB 'Paging[0-9][0-9][0-9][0-9]'").run();
    db.close();
    await context.close();
  }
});
