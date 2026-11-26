import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { industryDefinition } from '../dist/node/viewer/industries.js';
import { parseSave } from '../dist/node/parser/parse.js';
import { decodeMap, encodeMap, summarize } from '../dist/node/shared/mapdata.js';

const scope = 'urbangames_campaign_mission_05';
const refinery = 'assets/oil_refinery/oil_refinery.con';

test('campaign constructs keep their namespace and world axes through publication', async () => {
  const word = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const string = s => Buffer.concat([word(Buffer.byteLength(s)), Buffer.from(s)]);
  const matrix = Buffer.alloc(64);
  [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 84, 12, 0, 1].forEach((v, i) => matrix.writeFloatLE(v, i * 4));
  // Format 605 uses the same tile and construction records as 604.
  const list = 256, q = list + 32 + 2 * 12;
  const terrain = Buffer.alloc(q + 2 * 8454);
  terrain.writeUInt32LE(0x2a2a6674); terrain.writeUInt32LE(605, 4);
  for (const at of [list - 8, list - 4, q - 28, q - 4]) terrain.writeUInt32LE(2, at);
  terrain.writeUInt32LE(1, list + 12);
  for (const at of [q, q + 8454]) terrain.writeUInt32LE(4225, at);
  const records = [
    ['', 'industries/oil_refinery/oil_refinery.con'],
    [scope, refinery],
    ['', 'urbangames_campaign_mission_08::/industries/oil_refinery/oil_refinery_2.con'],
    ['', 'urbangames_campaign_mission_01::/industries/forest/forest.con'],
    ['', 'industries/forest/forest.con'],
  ];
  const save = Buffer.concat([terrain, ...records.flatMap(([ns, path]) => [string(ns), string(path), word(0), matrix])]);
  const map = await parseSave({ size: save.length, read: async (o, n) => save.subarray(o, o + n) });
  const published = await decodeMap(await encodeMap(map));
  assert.equal(published.version, 605);
  assert.equal(published.sourceSha256, createHash('sha256').update(save).digest('hex'));
  assert.equal(summarize(published).industries, records.length);
  assert.deepEqual(published.fac.map(f => industryDefinition(f.path)?.id), [
    'oil_refinery', scope + '--oil_refinery', 'urbangames_campaign_mission_08--oil_refinery_2',
    'urbangames_campaign_mission_01--forest', 'forest',
  ]);
  assert.deepEqual(published.fac[1].axes, [0, 1, -1, 0]);
  assert.deepEqual([published.fac[1].x, published.fac[1].y], [84, 12]);
  assert.equal(industryDefinition(scope + '::/industries/oil_refinery/oil_refinery.con'), null);
});

test('industry silhouettes survive marker decluttering, detail loading and style switches', async () => {
  const { drawIndustries } = await import('../dist/node/viewer/map-view.js');
  const outline = { path: 'outline', fill: '#888', rule: 'evenodd' };
  const detail = { layers: [outline, { ...outline, path: 'roof' }] };
  const sites = [{ planId: 'factory', industry: 'factory', axes: [0, 1, -1, 0], x: 12, y: 24 }];
  const view = {
    industries: sites, industryFilter: () => '', isEnabled: () => true, industryStyle: 'middle',
    art: { catalog: { industries: { factory: { radius: 30 } } },
      industryBases: new Map([['factory', detail]]), industryShapes: new Map([['factory', null]]) },
    markerVisible: () => false,
  };
  const fills = [], ctx = { transform() {}, scale() {}, save() {}, restore() {}, stroke() {}, fill(path) { fills.push(path); } };
  function draw(z) {
    view.z = z; fills.length = 0;
    drawIndustries(ctx, view, [-100, -100, 100, 100]);
    return [...fills];
  }
  for (const waterSite of [false, true]) {
    sites[0].waterSite = waterSite;
    for (const zoom of [.02, .05, .44]) assert.deepEqual(draw(zoom), ['outline']);
    assert.deepEqual(draw(.45), ['outline', 'roof']);
  }
  view.industryStyle = 'late';
  assert.deepEqual(draw(1), ['outline']);
  view.art.industryShapes.set('factory', detail);
  assert.deepEqual(draw(1), ['outline', 'roof']);
  view.industryFilter = () => 'mine';
  assert.deepEqual(draw(.2), []);
  view.industryFilter = () => '';
  view.isEnabled = () => false;
  assert.deepEqual(draw(1), []);
});
