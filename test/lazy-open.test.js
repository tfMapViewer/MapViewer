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

test('middle drag rotates the local preview and releases outside the canvas', { skip: skipReason }, async () => {
  const page = await browser.newPage();
  try {
    await page.addInitScript(() => { window.__tf3EnableBench = true; });
    await page.goto(base);
    await page.setInputFiles('#file', minimalValidSave('rotation.sav'));
    await page.waitForFunction(() => window.__tf3Viewer?.view.map && document.querySelector('#overlay').hidden);
    const canvas = await page.locator('#map').boundingBox();
    const x = Math.floor(canvas.x + canvas.width / 2), y = Math.floor(canvas.y + canvas.height / 2);
    const camera = () => page.evaluate(() => {
      const { view } = window.__tf3Viewer;
      return [view.cx, view.cy, view.z, view.angle];
    });
    await page.evaluate(() => {
      window.rotationPicks = 0;
      window.__tf3Viewer.view.onInfo = () => { window.rotationPicks++; };
    });
    const initial = await camera();
    await page.mouse.move(x, y);
    await page.mouse.down({ button: 'middle' });
    assert.deepEqual(await camera(), initial);
    await page.mouse.move(x + 74, y, { steps: 6 });
    const rotated = [...initial.slice(0, 3), 37];
    assert.deepEqual(await camera(), rotated);
    await page.mouse.move(x + 74, canvas.y - 2);
    await page.mouse.up({ button: 'middle' });
    await page.mouse.move(x, y);
    assert.deepEqual(await camera(), rotated);
    assert.equal(await page.evaluate(() => window.rotationPicks), 0);
    await page.evaluate(() => {
      document.addEventListener('contextmenu', e => { window.menuPrevented = e.defaultPrevented; }, { once: true });
    });
    await page.mouse.click(x, y, { button: 'right' });
    assert.equal(await page.evaluate(() => window.menuPrevented), true);
    assert.equal(await page.evaluate(() => window.rotationPicks), 0);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(x - 40, y - 20);
    await page.mouse.up({ button: 'right' });
    const right = await camera();
    assert.notEqual(right[0], rotated[0]);
    assert.deepEqual(right.slice(2), rotated.slice(2));
    await page.mouse.down({ button: 'left' });
    await page.mouse.move(x, y);
    const afterOppositeDrags = await camera();
    assert.ok(Math.hypot(afterOppositeDrags[0] - rotated[0], afterOppositeDrags[1] - rotated[1]) < 1e-6);
    await page.mouse.up({ button: 'left' });
    await page.mouse.down({ button: 'left' });
    await page.mouse.move(x + 40, y + 20);
    await page.mouse.up({ button: 'left' });
    const panned = await camera();
    const radians = 37 * Math.PI / 180, a = Math.cos(radians), b = Math.sin(radians);
    assert.ok(Math.abs(panned[0] - (rotated[0] - (40 * a + 20 * b) / rotated[2])) < 1e-6);
    assert.ok(Math.abs(panned[1] - (rotated[1] - (40 * b - 20 * a) / rotated[2])) < 1e-6);
    await page.mouse.wheel(0, -100);
    await page.waitForFunction(old => window.__tf3Viewer.view.z > old, panned[2]);
    const zoomed = await camera();
    const dx = x + 40 - (canvas.x + canvas.width / 2), dy = y + 20 - (canvas.y + canvas.height / 2);
    const delta = 1 / panned[2] - 1 / zoomed[2];
    assert.ok(Math.abs(zoomed[0] - panned[0] - (dx * a + dy * b) * delta) < 1e-6);
    assert.ok(Math.abs(zoomed[1] - panned[1] - (dx * b - dy * a) * delta) < 1e-6);
    assert.equal(zoomed[3], 37);
    await page.click('#north');
    await page.waitForFunction(() => window.__tf3Viewer.view.angle === 0);
    assert.deepEqual(await camera(), [...zoomed.slice(0, 3), 0]);
  } finally {
    await page.close();
  }
});

test('camera buttons ease, accept interruption, and respect reduced motion', { skip: skipReason }, async () => {
  const page = await browser.newPage();
  try {
    await page.addInitScript(() => { window.__tf3EnableBench = true; });
    await page.goto(base);
    await page.setInputFiles('#file', minimalValidSave('motion.sav'));
    await page.waitForFunction(() => window.__tf3Viewer?.view.map && document.querySelector('#overlay').hidden);
    // Advance the viewer's animation clock independently of host rendering speed.
    await page.clock.install();
    const state = () => page.evaluate(() => {
      const { cx, cy, z, angle, framing } = window.__tf3Viewer.view;
      return { cx, cy, z, angle, framing };
    });
    const click = id => page.locator(id).evaluate(button => button.click());
    await page.clock.pauseAt(new Date(Date.now() + 1000));
    await page.evaluate(() => window.__tf3Viewer.view.setCamera(20, 30, .2, 350));
    await click('#north');
    await page.clock.runFor(96);
    const mid = await state();
    assert.ok(mid.angle > 350 && mid.angle < 360);
    assert.deepEqual([mid.cx, mid.cy, mid.z], [20, 30, .2]);
    await page.clock.runFor(300);
    assert.equal((await state()).angle, 0);

    await click('#rotate');
    await click('#rotate');
    await page.clock.runFor(600);
    assert.equal((await state()).angle, 180);

    await click('#rotate');
    await page.clock.runFor(80);
    await page.mouse.move(450, 300);
    await page.mouse.down();
    const stopped = await state();
    assert.ok(stopped.angle > 180 && stopped.angle < 270);
    await page.clock.runFor(600);
    assert.deepEqual(await state(), stopped);
    await page.mouse.up();

    await click('#plus');
    await page.clock.runFor(112);
    assert.ok((await state()).z > .2 && (await state()).z < .32);
    await page.clock.runFor(250);
    assert.equal((await state()).z, .2 * 1.6);
    await click('#fit');
    await page.clock.runFor(550);
    assert.equal((await state()).framing, 'contain');

    await page.evaluate(() => window.__tf3Viewer.view.focus({ x: 10, y: 20, city: true }));
    await page.clock.runFor(240);
    const flight = await state();
    assert.notEqual(flight.cx, 10);
    assert.notEqual(flight.z, .24);
    await page.clock.runFor(400);
    assert.deepEqual(await state(), { cx: 10, cy: 20, z: .24, angle: stopped.angle, framing: null });

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await click('#north');
    assert.equal((await state()).angle, 0);
    await click('#fill');
    assert.equal((await state()).framing, 'cover');
  } finally {
    await page.close();
  }
});

test('published camera survives framing, resize and reload while default links stay adaptive', { skip: skipReason }, async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  try {
    await page.addInitScript(() => {
      window.__tf3EnableBench = true;
      window.cameraWrites = [];
      const replace = history.replaceState.bind(history);
      history.replaceState = (state, title, url) => {
        if (url && new URL(url, location.href).pathname.startsWith('/m/')) window.cameraWrites.push(String(url));
        replace(state, title, url);
      };
    });
    const ready = () => page.waitForFunction(() => window.__tf3Viewer?.view.map && document.querySelector('#overlay').hidden);
    const openSave = async name => {
      await page.goto(base);
      await page.setInputFiles('#file', minimalValidSave(name));
      await ready();
    };
    const publish = async () => {
      await page.click('#publish summary');
      await page.click('#publish-form button[type=submit]');
      await page.waitForURL(url => url.pathname.startsWith('/m/'));
    };
    const camera = () => page.evaluate(() => {
      const { cx, cy, z, angle } = window.__tf3Viewer.view;
      return [Number(cx.toFixed(1)), Number(cy.toFixed(1)), Number(z.toFixed(6)), angle];
    });
    const hashCamera = () => new URL(page.url()).hash.slice(2).split(',').map(Number);

    await openSave('default.sav');
    await publish();
    const defaultUrl = page.url();
    assert.equal(new URL(defaultUrl).hash, '');
    await page.setViewportSize({ width: 390, height: 840 });
    await page.waitForFunction(() => window.__tf3Viewer.view.cv.width === Math.round(390 * devicePixelRatio));
    assert.equal(new URL(page.url()).hash, '');
    assert.equal(await page.evaluate(() => window.cameraWrites.length), 1);

    await page.setViewportSize({ width: 1280, height: 800 });
    await openSave('chosen.sav');
    await page.mouse.move(500, 350);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(574, 350);
    await page.mouse.up({ button: 'middle' });
    await page.click('#fit');
    const chosen = await camera();
    assert.equal(chosen[3], 37);
    await publish();
    assert.deepEqual(hashCamera(), chosen);
    assert.equal(await page.evaluate(() => window.cameraWrites.length), 1);

    await page.reload();
    await ready();
    assert.deepEqual(await camera(), chosen);
    await page.click('#fit');
    await page.setViewportSize({ width: 390, height: 840 });
    await page.waitForFunction(old => {
      const zoom = window.__tf3Viewer.view.z.toFixed(6);
      return Number(zoom) !== old && location.hash.split(',')[2] === zoom;
    }, chosen[2]);
    const resized = await camera();
    assert.deepEqual(hashCamera(), resized);
    assert.equal(await page.inputValue('#share-url'), page.url());
    await page.reload();
    await ready();
    assert.deepEqual(await camera(), resized);

    // Navigate through the SPA while the previous map has a pending camera write.
    await page.evaluate(url => {
      document.querySelector('#plus').click();
      const link = document.createElement('a');
      link.href = url;
      link.dataset.link = '';
      document.body.append(link);
      link.click();
    }, defaultUrl);
    await page.waitForURL(defaultUrl);
    await ready();
    await page.waitForTimeout(160);
    assert.equal(page.url(), defaultUrl);
    assert.equal(await page.evaluate(() => window.__tf3Viewer.view.framing), 'initial');
  } finally {
    await page.close();
  }
});
