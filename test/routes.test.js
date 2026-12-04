import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import {
  isLocalBusOrTramLine,
  isOverviewFoldedLine,
  legProvenanceSummary,
  lineCategories,
  lineEndpoints,
  lineLengthMetres,
  lineModeKeys,
  resolveLegSegments,
} from '../dist/node/viewer/route-presentation.js';
import { AIR_MODES, HELI_MODES, TRAM_MODES, packRouteDocument, unpackRouteDocument, validateRouteDocument } from '../dist/node/shared/route-data.js';
import { decodeMap, encodeMap, summarize } from '../dist/node/shared/mapdata.js';
import { readSnapshot, snapshotMap } from '../dist/node/shared/local-preview.js';
import {
  buildRouteLayout,
  clusterFocusedStops,
  maxParallelLinesForZoom,
  pointToPolylineDistance,
  projectOffsetPolyline,
  sampleLineArrows,
  uniqueStrokeColors,
} from '../dist/node/viewer/line-layout.js';

const CHROMIUM = process.env.CHROMIUM || '/usr/bin/chromium';
const built = existsSync(new URL('../dist/client/index.html', import.meta.url));
const browserSkip = !existsSync(CHROMIUM) ? 'chromium missing' : !built ? 'client not built' : false;

function sampleRouteDoc() {
  return {
    schemaVersion: 1,
    hash: 'a'.repeat(64),
    date: '1998-06-12',
    version: 605,
    warnings: [],
    lines: [
      {
        id: 101,
        name: 'G1 白山—北港特快',
        color: '#e65555',
        modes: 384,
        stops: [
          { id: 10, name: '白山总站', station: 1, terminal: 0, x: 0, y: 0, platform: [0, 0] },
          { id: 20, name: '临河枢纽', station: 2, terminal: 0, x: 1000, y: 0, platform: [1000, 0] },
          { id: 30, name: '北港东站', station: 3, terminal: 0, x: 2000, y: 500, platform: [2000, 500] },
        ],
        legs: [
          {
            from: 0,
            to: 1,
            observed: {
              extent: 'full',
              xy: [0, 0, 500, 0, 1000, 0],
              keys: [6553600001, -6553600002],
            },
          },
          {
            from: 1,
            to: 2,
            observed: { extent: 'partial', xy: [1500, 250, 2000, 500], interpolatedBeforeEdge: [1] },
            estimate: { profile: 'rail', xy: [1000, 0, 1500, 250, 2000, 500], keys: [6553600003] },
          },
          {
            from: 2,
            to: 0,
            estimate: { profile: 'rail', xy: [2000, 500, 1500, 250, 1000, 0, 500, 0, 0, 0] },
          },
        ],
      },
      {
        id: 102,
        name: 'C2 城际普客',
        color: '#f2a83b',
        modes: 0,
        stops: [
          { id: 10, name: '白山总站', station: 1, terminal: 1, x: 0, y: 0, platform: [0, 0] },
          { id: 20, name: '临河枢纽', station: 2, terminal: 1, x: 1000, y: 0, platform: [1000, 0] },
          { id: 40, name: '南湾镇', station: 4, terminal: 0, x: 1000, y: -800, platform: [1000, -800] },
        ],
        legs: [
          {
            from: 0,
            to: 1,
            estimate: { profile: 'rail', xy: [0, 0, 500, 0, 1000, 0] },
          },
          {
            from: 1,
            to: 2,
            estimate: { profile: 'rail', xy: [1000, 0, 1000, -800] },
          },
        ],
      },
      {
        id: 201,
        name: '白山 1 路公交',
        color: '#4ade80',
        modes: 8,
        stops: [
          { id: 10, name: '白山总站', x: 0, y: 0, platform: [0, 0] },
        ],
        legs: [],
      },
      {
        id: 401,
        name: '内河货轮',
        color: '#38bdf8',
        modes: 1024,
        stops: [
          { id: 50, name: '内河港', x: 200, y: -300, platform: [200, -300] },
          { id: 60, name: '北港码头', x: 2200, y: -300, platform: [2200, -300] },
        ],
        legs: [
          {
            from: 0,
            to: 1,
            estimate: { method: 'water-grid', xy: [200, -300, 1200, -300, 2200, -300], anchorGapMeters: [12.5, 8.2] },
          },
          {
            from: 1,
            to: 0,
            history: { method: 'earlier-vehicle', date: '1997-01-01', sourceHash: 'b'.repeat(64), xy: [2200, -300, 200, -300] },
          },
        ],
      },
    ],
  };
}

test('RouteDocument validates, packs, and unpacks losslessly including >32-bit edge keys and provenance', () => {
  const doc = sampleRouteDoc();
  assert.equal(validateRouteDocument(doc), true);
  const packed = packRouteDocument(doc);
  const unpacked = unpackRouteDocument(packed);
  assert.deepEqual(unpacked, doc);

  assert.equal(validateRouteDocument({ schemaVersion: 2, lines: [] }), false);
  assert.equal(validateRouteDocument({ schemaVersion: 1, lines: [{ id: 1, name: 'x', color: 'red', modes: 8, stops: [], legs: [] }] }), false);
});

test('encodeMap/decodeMap and snapshotMap/readSnapshot round-trip optional routes without breaking legacy maps', async () => {
  const routes = sampleRouteDoc();
  const baseMap = {
    version: 605,
    date: '1998-06-12',
    sourceSha256: 'a'.repeat(64),
    terrain: { w: 16, h: 16, left: 0, top: 128, pixels: new Uint8Array(256).fill(20) },
    edges: [],
    cities: [{ name: '白山', x: 64, y: 64, buildings: 10 }],
    fac: [],
  };

  // Without routes
  const legacyBytes = await encodeMap(baseMap);
  const legacyDecoded = await decodeMap(legacyBytes);
  assert.equal(legacyDecoded.routes, undefined);
  assert.equal(summarize(legacyDecoded).lines, undefined);

  // With routes (share codec + local preview snapshot)
  const mapWithRoutes = { ...baseMap, routes };
  const bytes = await encodeMap(mapWithRoutes);
  const decoded = await decodeMap(bytes);
  assert.deepEqual(decoded.routes, routes);
  assert.equal(summarize(decoded).lines, routes.lines.length);

  const restored = await readSnapshot(snapshotMap(mapWithRoutes));
  assert.deepEqual(restored.routes, routes);
});

test('line classification, endpoints, provenance, and leg resolution handle modes=0, trams, single-stop and partial legs', () => {
  const doc = sampleRouteDoc();
  const [express, inferredRail, singleBus, water] = doc.lines;

  assert.deepEqual(lineModeKeys(express), ['rail']);
  assert.deepEqual(lineModeKeys(inferredRail), ['rail']);
  assert.deepEqual(lineModeKeys({ ...singleBus, modes: TRAM_MODES }), ['tram']);
  assert.deepEqual(lineCategories(express), ['铁路']);
  assert.deepEqual(lineCategories(express, true), ['Rail']);
  assert.deepEqual(lineCategories(inferredRail), ['铁路']);
  assert.deepEqual(lineCategories(inferredRail, true), ['Rail']);
  assert.deepEqual(lineCategories({ ...singleBus, modes: TRAM_MODES }), ['有轨电车']);
  assert.deepEqual(lineCategories({ ...singleBus, modes: TRAM_MODES }, true), ['Tram']);
  assert.deepEqual(lineCategories(water, true), ['Water']);
  assert.equal(isLocalBusOrTramLine(singleBus), true);
  assert.equal(isLocalBusOrTramLine(express), false);
  assert.equal(isOverviewFoldedLine(singleBus), true);
  assert.equal(isOverviewFoldedLine({ ...singleBus, modes: AIR_MODES }), true);
  assert.equal(isOverviewFoldedLine({ ...singleBus, modes: HELI_MODES }), true);
  assert.equal(isOverviewFoldedLine(express), false);
  assert.equal(isOverviewFoldedLine(water), false);

  assert.deepEqual(lineEndpoints(singleBus).map(e => e.role), ['首末站']);
  assert.deepEqual(lineEndpoints(singleBus, true).map(e => e.role), ['Terminal']);
  assert.deepEqual(lineEndpoints(express).map(e => e.role), ['首站', '末站']);
  assert.deepEqual(lineEndpoints(express, true).map(e => e.role), ['Origin', 'Destination']);

  // Partial observed + estimate leg returns estimate underneath observed when showEstimate is true
  const partialSegs = resolveLegSegments(express.legs[1], { showEstimate: true, showHistory: true });
  assert.deepEqual(partialSegs.map(s => s.kind), ['estimate', 'observed']);
  const obsOnlySegs = resolveLegSegments(express.legs[1], { showEstimate: false, showHistory: false });
  assert.deepEqual(obsOnlySegs.map(s => s.kind), ['observed']);

  assert.equal(legProvenanceSummary(express.legs[0], true).label, 'Saved path');
  assert.equal(legProvenanceSummary(express.legs[1], true).label, 'Partial + routed');
  assert.equal(legProvenanceSummary(water.legs[0]).label, '算法计算');
  assert.equal(legProvenanceSummary(water.legs[0], true).label, 'Routed');
  assert.equal(legProvenanceSummary(water.legs[1]).label, '历史推断');
  assert.equal(legProvenanceSummary(water.legs[1], true).label, 'Historical');
  assert.equal(legProvenanceSummary(undefined, true).label, 'No path');
  assert.ok(lineLengthMetres(express) > 4000);
});

test('buildRouteLayout splits shared trunks into CorridorArcs and counts unique lines per hub', () => {
  const doc = sampleRouteDoc();
  const layout = buildRouteLayout(doc.lines, { showEstimate: true, showHistory: true });

  // Both line 101 and line 102 traverse (0,0)-(500,0)-(1000,0) and then branch at (1000,0).
  const sharedTrunk = layout.arcs.find(a => a.members.length === 2);
  assert.ok(sharedTrunk, 'expected a shared trunk arc carrying 2 distinct lines');
  assert.deepEqual(sharedTrunk.members.map(m => m.line.id).sort(), [101, 102]);
  assert.equal(sharedTrunk.length, 1000);

  // Station 10 (白山总站) serves lines 101, 102, and 201 (3 distinct lines).
  const baishanHub = layout.hubById.get(10);
  assert.ok(baishanHub);
  assert.equal(baishanHub.lines.length, 3);
});

test('projectOffsetPolyline shifts parallel tracks cleanly and pointToPolylineDistance measures screen hit distance', () => {
  const shifted = projectOffsetPolyline([0, 0, 100, 0, 200, 0], 0, 100, 1, 5);
  assert.equal(shifted.length, 6);
  // Horizontal line eastward has screen normal (0, +1), so y shifts by +5 from 100 to 105.
  assert.ok(Math.abs(shifted[1] - 105) < 1e-4);
  assert.ok(Math.abs(shifted[3] - 105) < 1e-4);
  assert.ok(Math.abs(shifted[5] - 105) < 1e-4);

  assert.ok(Math.abs(pointToPolylineDistance(50, 108, shifted) - 3) < 1e-4);

  // Endpoint tapering eases smoothly from 0 at a switch vertex to full parallel offset without gaps.
  const tapered = projectOffsetPolyline([0, 0, 200, 0], 0, 100, 1, 6, [1, 0], { start: true, end: false, px: 24 });
  assert.ok(tapered.length >= 6, 'expected inserted ramp vertex for straight switch segment');
  assert.ok(Math.abs(tapered[0] - 0) < 1e-4 && Math.abs(tapered[1] - 100) < 1e-4, 'start lands exactly on switch vertex');
  assert.ok(Math.abs(tapered[tapered.length - 1] - 106) < 1e-4, 'rest of arc reaches full +6px parallel offset');
});

test('clusterFocusedStops dynamically merges close platforms in overview and splits them in close-up', () => {
  const stops = [
    { id: 10, name: '武汉 车站', station: 1, terminal: 0, platform: [10, 0] },
    { id: 20, name: '海拉尔', station: 2, terminal: 0, platform: [500, 0] },
    { id: 10, name: '武汉 车站', station: 1, terminal: 1, platform: [0, 0] },
    { id: 20, name: '海拉尔', station: 2, terminal: 0, platform: [500, 0] },
  ];

  // Overview zoom (z = 1): Wuhan's two platforms are 10px apart (< 26px) -> merged into 1·3.
  const overview = clusterFocusedStops(stops, 0, 0, 1, 0);
  assert.equal(overview.length, 2);
  assert.deepEqual(overview[0].visits, [1, 3]);
  assert.equal(overview[0].sx, 5);
  assert.deepEqual(overview[1].visits, [2, 4]);

  // Close-up zoom (z = 4): Wuhan's two platforms are 40px apart (>= 26px) -> split into 1 and 3 on their own tracks,
  // while Hailar's same-platform visits (0px apart) stay merged as 2·4.
  const closeup = clusterFocusedStops(stops, 0, 0, 4, 0);
  assert.equal(closeup.length, 3);
  assert.deepEqual(closeup.map(c => c.visits), [[1], [2, 4], [3]]);
  assert.equal(closeup[0].sx, 40);
  assert.equal(closeup[2].sx, 0);
});

test('sampleLineArrows hides arrows when zoomed out and separates opposing parallel tracks in close-up', () => {
  const doubleTrackLine = {
    id: 1,
    name: '双线测试',
    color: '#ef4444',
    modes: 384,
    stops: [],
    legs: [
      { from: 0, to: 1, observed: { extent: 'full', xy: [0, 0, 400, 0] } },
      { from: 1, to: 0, observed: { extent: 'full', xy: [400, 6, 0, 6] } },
    ],
  };

  // Zoomed out (< LINE_ARROW_MIN_ZOOM): hidden.
  assert.equal(sampleLineArrows(doubleTrackLine, 50, 200, 0.2, { width: 800, height: 600 }).length, 0);

  // Medium zoom (z = 0.8): 6m track spacing = 4.8px (< 8px) -> opposing arrows suppressed to avoid collisions.
  assert.equal(sampleLineArrows(doubleTrackLine, 50, 200, 0.8, { width: 800, height: 600 }).length, 0);

  // Close-up zoom (z = 2.0): 6m track spacing = 12px (> 8px) -> both directions render clean arrows.
  const closeArrows = sampleLineArrows(doubleTrackLine, 50, 200, 2.0, { width: 800, height: 600 });
  assert.ok(closeArrows.some(a => a.dx > 0.9), 'expected eastbound arrows on lower track');
  assert.ok(closeArrows.some(a => a.dx < -0.9), 'expected westbound arrows on upper track');
});

test('Option C zoom-adaptive overlap switches from alternating stripes to tight in-track parallel ribbons', () => {
  assert.equal(maxParallelLinesForZoom(0.9), 1);
  assert.equal(maxParallelLinesForZoom(1.6), 3);
  assert.equal(maxParallelLinesForZoom(2.8), 4);
  assert.deepEqual(
    uniqueStrokeColors(['#7fffff', '#7FFFFF', '#d4b44a', '#ef4444', '#22c55e', '#a855f7']),
    ['#7fffff', '#d4b44a', '#ef4444', '#22c55e'],
  );
});

async function publishTestMap(base, map, title) {
  const payload = await encodeMap(map, { sourceName: `${title}.sav` });
  const meta = Buffer.from(JSON.stringify({ title, author: 'test', listed: true, sourceName: `${title}.sav` }));
  const thumb = Buffer.from('RIFF\x18\x00\x00\x00WEBPVP8 \x0c\x00\x00\x000\x01\x00\x9d\x01*\x01\x00\x01\x00\x00\x00', 'binary');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(meta.length, 0);
  const tHead = Buffer.alloc(4);
  tHead.writeUInt32LE(thumb.length, 0);
  const res = await fetch(base + '/api/maps', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: Buffer.concat([head, meta, tHead, thumb, Buffer.from(payload)]),
  });
  assert.equal(res.status, 201);
  return (await res.json()).id;
}

test('viewer line drawer, route strip, overlap modes and hub lookup work end-to-end in Chromium (zh & en)', { skip: browserSkip }, async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'tf3-routes-ui-'));
  process.env.DATA_DIR = dataDir;
  process.env.ENGLISH_HOSTS = 'localhost';
  const { server } = await import('../server/server.js');
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const port = server.address().port;
  const base = 'http://127.0.0.1:' + port;
  const enBase = 'http://localhost:' + port;
  let browser;
  try {
    const terrain = { w: 64, h: 64, left: -1024, top: 1536, pixels: new Uint8Array(64 * 64).fill(24) };
    const legacyId = await publishTestMap(base, {
      version: 605,
      date: '1998-06-12',
      sourceSha256: '2'.repeat(64),
      terrain,
      edges: [],
      cities: [{ name: '旧图城', x: 0, y: 0, buildings: 8 }],
      fac: [],
    }, '无线路旧图');

    const routedId = await publishTestMap(base, {
      version: 605,
      date: '1998-06-12',
      sourceSha256: '3'.repeat(64),
      terrain,
      edges: [],
      cities: [{ name: '白山', x: 0, y: 0, buildings: 18 }],
      fac: [
        { name: '白山总站', x: 0, y: 0, path: 'stations/rail/modular_station.con', axes: [1, 0, 0, 1], slots: [], entityId: 1 },
        { name: '临河枢纽', x: 1000, y: 0, path: 'stations/rail/modular_station.con', axes: [1, 0, 0, 1], slots: [], entityId: 2 },
      ],
      routes: sampleRouteDoc(),
    }, '白山线路测试图');

    browser = await chromium.launch({ executablePath: CHROMIUM, args: ['--no-sandbox'] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', err => pageErrors.push(err));

    // 1. Legacy map without routes hides all line controls.
    await page.goto(`${base}/m/${legacyId}`);
    await page.waitForSelector('#overlay', { state: 'hidden' });
    assert.equal(await page.locator('#line-toggle').isVisible(), false);
    assert.equal(await page.locator('#line-drawer').isVisible(), false);
    assert.equal(await page.locator('#route-strip').isVisible(), false);

    // 2. Map with routes exposes dock toggle and persistent drawer.
    await page.goto(`${base}/m/${routedId}`);
    await page.waitForSelector('#overlay', { state: 'hidden' });
    await page.waitForSelector('#line-toggle:not([hidden])');
    assert.match(await page.textContent('#line-toggle'), /线路 · 4/);

    await page.click('#line-toggle');
    await page.waitForSelector('#line-drawer:not([hidden])');
    assert.equal(await page.locator('#line-list .line-row').count(), 4);
    assert.equal(await page.locator('#strip-legend, #line-opt-estimate, #line-opt-history').count(), 0);
    assert.equal(await page.locator('#line-opt-hubs').isChecked(), false);

    await page.click('#places');
    await page.waitForSelector('#line-drawer', { state: 'hidden' });
    assert.equal(await page.locator('#line-toggle').getAttribute('aria-expanded'), 'false');
    await page.fill('#places-search', '临河枢纽');
    await page.locator('#places-detail .places-row').filter({ hasText: '临河枢纽' }).click();
    assert.match(await page.textContent('#info'), /临河枢纽/);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#places-menu').evaluate(panel => panel.open), false);

    await page.click('#layer-menu summary');
    // Clicking and dragging on the map must NOT close #layer-menu.
    await page.mouse.click(960, 420);
    await page.mouse.move(960, 420);
    await page.mouse.down();
    await page.mouse.move(1080, 480, { steps: 4 });
    await page.mouse.up();
    assert.equal(await page.locator('#layer-menu').evaluate(panel => panel.open), true);

    await page.click('#places');
    assert.equal(await page.locator('#layer-menu').evaluate(panel => panel.open), false);
    assert.equal(await page.locator('#places-menu').evaluate(panel => panel.open), true);
    // Clicking and dragging on the map must NOT close #places-menu.
    await page.mouse.click(960, 420);
    await page.mouse.move(960, 420);
    await page.mouse.down();
    await page.mouse.move(1060, 380, { steps: 4 });
    await page.mouse.up();
    assert.equal(await page.locator('#places-menu').evaluate(panel => panel.open), true);
    await page.keyboard.press('Escape');
    await page.click('#line-toggle');
    await page.locator('#layer-menu summary').press('Enter');
    await page.waitForSelector('#line-drawer', { state: 'hidden' });
    await page.click('#line-toggle');
    assert.equal(await page.locator('#layer-menu').evaluate(panel => panel.open), false);

    // Clicking and dragging empty map area does NOT auto-close the persistent left drawer.
    await page.mouse.click(960, 420);
    await page.mouse.move(960, 420);
    await page.mouse.down();
    await page.mouse.move(1040, 460, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    assert.equal(await page.locator('#line-drawer').isVisible(), true);

    // Search filters by line name and stop name.
    await page.fill('#line-search', '南湾镇');
    assert.equal(await page.locator('#line-list .line-row').count(), 1);
    assert.match(await page.textContent('#line-list .line-row'), /C2 城际普客/);
    await page.click('#line-search-clear');
    assert.equal(await page.locator('#line-list .line-row').count(), 4);

    // Mode icon bar supports multi-select; none active shows all modes.
    await page.click('#line-mode-bar [data-mode-group="rail"]');
    assert.equal(await page.getAttribute('#line-mode-bar [data-mode-group="rail"]', 'aria-pressed'), 'true');
    assert.equal(await page.locator('#line-list .line-row').count(), 2);
    await page.click('#line-mode-bar [data-mode-group="water"]');
    assert.equal(await page.getAttribute('#line-mode-bar [data-mode-group="water"]', 'aria-pressed'), 'true');
    assert.equal(await page.locator('#line-list .line-row').count(), 3);
    await page.click('#line-mode-bar [data-mode-group="rail"]');
    assert.equal(await page.locator('#line-list .line-row').count(), 1);
    await page.click('#line-mode-bar [data-mode-group="water"]');
    assert.equal(await page.locator('#line-list .line-row').count(), 4);
    await page.click('#line-mode-bar [data-mode-group="road"]');
    assert.equal(await page.locator('#line-list .line-row').count(), 1);
    await page.click('#line-mode-bar [data-mode-group="road"]');
    assert.equal(await page.locator('#line-list .line-row').count(), 4);

    // Sort dropdown orders by length (longest/shortest) and by name (zh-CN pinyin).
    await page.selectOption('#line-sort-select', 'length-desc');
    assert.match(await page.locator('#line-list .line-row .line-name').first().textContent(), /G1 白山—北港特快/);
    await page.selectOption('#line-sort-select', 'length-asc');
    assert.match(await page.locator('#line-list .line-row .line-name').first().textContent(), /白山 1 路公交/);
    await page.selectOption('#line-sort-select', 'stops-desc');
    assert.equal(await page.locator('#line-list .line-row').count(), 4);
    await page.selectOption('#line-sort-select', 'name');
    assert.match(await page.locator('#line-list .line-row .line-name').first().textContent(), /白山 1 路公交/);
    await page.selectOption('#line-sort-select', 'default');

    // Clicking a line opens the bottom route strip with numbered stops and uniform solid connectors.
    await page.locator('#line-list .line-row', { hasText: 'G1 白山—北港特快' }).click();
    await page.waitForSelector('#route-strip:not([hidden])');
    assert.equal(await page.textContent('#strip-title'), 'G1 白山—北港特快');
    assert.equal(await page.locator('#strip-stops .stop-pill').count(), 3);
    assert.deepEqual(await page.locator('#strip-stops .stop-seq').allTextContents(), ['1', '2', '3']);
    assert.equal(await page.locator('#strip-stops .leg-line').count(), 2);

    // Toggling hub count checkbox enables ×N hub markers cleanly without errors.
    await page.check('#line-opt-hubs');
    assert.equal(await page.locator('#line-opt-hubs').isChecked(), true);
    await page.uncheck('#line-opt-hubs');

    // Pin two overlapping rail lines for parallel comparison.
    await page.locator('#line-list .line-row', { hasText: 'G1 白山—北港特快' }).locator('.pin-toggle').click();
    await page.locator('#line-list .line-row', { hasText: 'C2 城际普客' }).locator('.pin-toggle').click();
    await page.waitForSelector('#line-pinned-bar:not([hidden])');
    assert.equal(await page.locator('#line-pinned-pills .pinned-pill').count(), 2);
    assert.equal(await page.textContent('#line-toggle'), '线路');

    // Eye button toggles map visibility between focus/pinned and showing all filtered lines.
    assert.equal(await page.getAttribute('#line-show-all-btn', 'aria-pressed'), 'false');
    await page.click('#line-show-all-btn');
    assert.equal(await page.getAttribute('#line-show-all-btn', 'aria-pressed'), 'true');
    assert.equal(await page.locator('#line-pinned-bar').isVisible(), false);
    await page.click('#line-show-all-btn');
    assert.equal(await page.getAttribute('#line-show-all-btn', 'aria-pressed'), 'false');
    assert.equal(await page.locator('#line-pinned-bar').isVisible(), true);

    // Click the hub count badge on 白山总站 in the route strip -> opens #line-map-card -> filter by station.
    await page.locator('#strip-stops .stop-pill', { hasText: '白山总站' }).locator('.stop-hub-cnt').click();
    await page.waitForSelector('#line-map-card:not([hidden])');
    assert.equal(await page.textContent('#line-card-title'), '站点 · 白山总站');
    assert.equal(await page.locator('#line-card-list .map-card-row').count(), 3);
    await page.locator('#line-card-foot button', { hasText: '左侧按站筛选' }).click();
    await page.waitForSelector('#line-station-filter:not([hidden])');
    assert.equal(await page.locator('#line-list .line-row').count(), 3);
    await page.click('#line-station-filter-clear');
    assert.equal(await page.locator('#line-list .line-row').count(), 4);

    // Select the water line to verify history legend swatch appears.
    await page.locator('#line-list .line-row', { hasText: '内河货轮' }).click();
    assert.equal(await page.textContent('#strip-title'), '内河货轮');

    // Escape closes the route strip cleanly.
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#route-strip').isVisible(), false);

    assert.deepEqual(pageErrors.map(e => e.message), []);
    await context.close();

    // 3. English host exercises the same routed map with English UI chrome and verbatim player names.
    const enContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const enPage = await enContext.newPage();
    const enErrors = [];
    enPage.on('pageerror', err => enErrors.push(err));

    await enPage.goto(`${enBase}/m/${routedId}`);
    await enPage.waitForSelector('#overlay', { state: 'hidden' });
    assert.equal(await enPage.evaluate(() => document.documentElement.lang), 'en');
    await enPage.waitForSelector('#line-toggle:not([hidden])');
    assert.equal(await enPage.textContent('#line-toggle'), 'Lines · 4');

    await enPage.click('#line-toggle');
    await enPage.waitForSelector('#line-drawer:not([hidden])');
    assert.equal(await enPage.textContent('#line-toggle'), 'Lines');
    assert.equal(await enPage.textContent('#line-drawer .drawer-title h2'), 'Transport lines');
    assert.equal(await enPage.getAttribute('#line-mode-bar [data-mode-group="rail"]', 'title'), 'Rail · 2 lines');
    assert.equal(await enPage.getAttribute('#line-mode-bar [data-mode-group="water"]', 'title'), 'Water · 1 line');
    assert.equal(await enPage.getAttribute('#line-mode-bar [data-mode-group="road"]', 'title'), 'Road (bus / truck) · 1 line');
    assert.equal(await enPage.getAttribute('#line-mode-bar [data-mode-group="tram"]', 'title'), 'Tram · 0 lines');
    assert.match(await enPage.getAttribute('#line-show-all-btn', 'title'), /Showing only selected and pinned lines/);

    // Player line/stop names stay verbatim while mode tags and metadata are localized in English.
    const expressRow = enPage.locator('#line-list .line-row', { hasText: 'G1 白山—北港特快' });
    assert.equal(await expressRow.locator('.mode-tag').textContent(), 'Rail');
    assert.match(await expressRow.locator('.line-sub').textContent(), /白山总站 → 北港东站 · 3 stops/);
    const busRow = enPage.locator('#line-list .line-row', { hasText: '白山 1 路公交' });
    assert.equal(await busRow.locator('.mode-tag').textContent(), 'Bus');
    assert.match(await busRow.locator('.line-sub').textContent(), /Single stop · 白山总站 · 1 stop/);

    // Mode filtering works via canonical keys (independent of translated labels).
    await enPage.click('#line-mode-bar [data-mode-group="rail"]');
    assert.equal(await enPage.locator('#line-list .line-row').count(), 2);
    await enPage.click('#line-mode-bar [data-mode-group="water"]');
    assert.equal(await enPage.locator('#line-list .line-row').count(), 3);
    await enPage.click('#line-mode-bar [data-mode-group="rail"]');
    await enPage.click('#line-mode-bar [data-mode-group="water"]');
    assert.equal(await enPage.locator('#line-list .line-row').count(), 4);

    // Empty mode filter renders English empty-state message.
    await enPage.click('#line-mode-bar [data-mode-group="tram"]');
    assert.equal(await enPage.locator('#line-list .drawer-empty').textContent(), 'No matching lines');
    await enPage.click('#line-mode-bar [data-mode-group="tram"]');
    assert.equal(await enPage.locator('#line-list .line-row').count(), 4);

    // Sorting by mode works via canonical mode keys in English mode.
    await enPage.selectOption('#line-sort-select', 'mode');
    assert.equal(await enPage.locator('#line-list .line-row .mode-tag').first().textContent(), 'Rail');
    await enPage.selectOption('#line-sort-select', 'default');

    // Pin two lines -> English pinned bar, unpin aria-label, and dock badge count when closed.
    await expressRow.locator('.pin-toggle').click();
    await enPage.locator('#line-list .line-row', { hasText: 'C2 城际普客' }).locator('.pin-toggle').click();
    await enPage.waitForSelector('#line-pinned-bar:not([hidden])');
    assert.equal(await enPage.textContent('#line-pinned-label'), 'Pinned (2)');
    assert.equal(await expressRow.locator('.pin-toggle').getAttribute('title'), 'Unpin');
    await enPage.click('#line-drawer-close');
    assert.equal(await enPage.textContent('#line-toggle'), 'Lines · 2');
    await enPage.click('#line-toggle');

    // Eye button toggles show-all in English mode with updated tooltip.
    await enPage.click('#line-show-all-btn');
    assert.equal(await enPage.getAttribute('#line-show-all-btn', 'aria-pressed'), 'true');
    assert.match(await enPage.getAttribute('#line-show-all-btn', 'title'), /Showing all filtered lines/);
    await enPage.click('#line-show-all-btn');
    assert.equal(await enPage.getAttribute('#line-show-all-btn', 'aria-pressed'), 'false');

    // Select a line -> English route strip, hover stop badge & shared corridor on canvas, inspect hub card.
    await expressRow.click();
    await enPage.waitForSelector('#route-strip:not([hidden])');
    assert.equal(await enPage.textContent('#strip-title'), 'G1 白山—北港特快');
    assert.equal(await enPage.textContent('#strip-mode'), 'Rail');
    assert.match(await enPage.textContent('#strip-meta'), /^3 stops · ~/);
    assert.equal(await enPage.textContent('#strip-fit'), 'Fit line');
    const firstStopPill = enPage.locator('#strip-stops .stop-pill', { hasText: '白山总站' });
    assert.equal(await firstStopPill.locator('.stop-hub-cnt').textContent(), '3 lines');

    // Focus stop #1 and hover its badge on the canvas -> English stop hover tip.
    await firstStopPill.click();
    await enPage.waitForTimeout(120);
    const mapBox = await enPage.locator('#map').boundingBox();
    assert.ok(mapBox);
    await enPage.mouse.move(mapBox.x + mapBox.width / 2, mapBox.y + mapBox.height / 2);
    await enPage.waitForSelector('#line-hover-tip:not([hidden])');
    assert.equal(await enPage.textContent('#line-hover-tip'), 'Stop 1 · 白山总站');

    // Hover and click the shared rail corridor east of 白山总站 -> English corridor hover tip & popover card.
    await enPage.mouse.move(mapBox.x + mapBox.width / 2 + 120, mapBox.y + mapBox.height / 2);
    await enPage.waitForFunction(() => /more \(click to choose\)$/.test(document.querySelector('#line-hover-tip')?.textContent || ''));
    await enPage.mouse.click(mapBox.x + mapBox.width / 2 + 120, mapBox.y + mapBox.height / 2);
    await enPage.waitForSelector('#line-map-card:not([hidden])');
    assert.equal(await enPage.textContent('#line-card-title'), 'Lines along this corridor');
    assert.equal(await enPage.textContent('#line-card-sub'), '2 lines share this segment');
    assert.equal(await enPage.locator('#line-card-foot button').first().textContent(), 'Pin all 2');

    // Hub badge opens English hub card and station filter bar.
    await firstStopPill.locator('.stop-hub-cnt').click();
    assert.equal(await enPage.textContent('#line-card-title'), 'Stop · 白山总站');
    assert.equal(await enPage.textContent('#line-card-sub'), '3 lines stop here');
    await enPage.locator('#line-card-foot button', { hasText: 'Filter by stop' }).click();
    await enPage.waitForSelector('#line-station-filter:not([hidden])');
    assert.equal(await enPage.textContent('#line-station-filter-text'), 'Stopping at: 白山总站');
    assert.equal(await enPage.locator('#line-list .line-row').count(), 3);

    // Enable hub counts, deselect line, and hover the hub badge at canvas center -> English hub hover tip.
    await enPage.keyboard.press('Escape');
    await enPage.check('#line-opt-hubs');
    await enPage.waitForTimeout(80);
    await enPage.mouse.move(mapBox.x + mapBox.width / 2, mapBox.y + mapBox.height / 2);
    await enPage.waitForSelector('#line-hover-tip:not([hidden])');
    assert.equal(await enPage.textContent('#line-hover-tip'), '白山总站 · 2 lines (click to inspect)');

    assert.deepEqual(enErrors.map(e => e.message), []);
    await enContext.close();
  } finally {
    if (browser) await browser.close();
    server.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('free-space edge gaps, flight parameters and water anchors survive publication', () => {
  const document = sampleRouteDoc();
  const leg = document.lines[0].legs[0];
  leg.observed = {extent: 'partial', xy: [4, 5, 6, 7], keys: [2 ** 35, null, -21]};
  for (const estimate of [
    {profile:'air', gates:[7,9], turnRadiusMeters:595, radiusSource:'other-leg'},
    {profile:'helicopter', gates:[1,3], departureMeters:240, departureSource:'other-leg'},
    {profile:'water', exactAnchors:true, anchorGapMeters:[0,0]},
  ]) {
    leg.estimate = {...estimate, xy:[4,5,6,7]};
    assert.deepEqual(unpackRouteDocument(packRouteDocument(document)), document);
  }
});

test('route strokes and stop anchors agree at a quarter turn', () => {
  const basis = [0, 1];
  const points = projectOffsetPolyline([10,20,30,40], 100, 150, 2, 0, basis);
  const [stop] = clusterFocusedStops([{id:1,name:'站',platform:[10,20]}],100,150,2,null,undefined,undefined,basis);
  assert.deepEqual(Array.from(points), [140,170,180,210]);
  assert.equal(stop.sx,140);
  assert.equal(stop.sy,170);
});
