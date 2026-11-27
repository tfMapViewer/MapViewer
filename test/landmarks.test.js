import test from 'node:test';
import assert from 'node:assert/strict';
import { landmarks } from '../dist/node/viewer/landmark-definitions.js';
import { landmarkConstruction, landmarkModel, placedLandmarks } from '../dist/node/viewer/landmarks.js';
import { isLandmarkConstruction, isLandmarkModel } from '../dist/node/shared/landmarks.js';
import { parseSave } from '../dist/node/parser/parse.js';
import { encodeMap, decodeMap } from '../dist/node/shared/mapdata.js';

const lighthouse = 'landmarks/lighthouse/lighthouse.con';
const deluxe = 'urbangames_deluxe_upgrade_pack';
const tower = 'landmarks/eiffel_tower/eiffel_tower.con';
const identity = [1, 0, 0, 1];

test('all landmark stages have exact resource identities; HQ uses its main module', () => {
  assert.equal(landmarks.length, 13);
  assert.equal(landmarks.filter(d => d.scope === 'base').length, 10);
  for (const d of landmarks) {
    assert.equal(landmarkConstruction(d.scope + '::/' + d.construction), d);
    assert.equal(isLandmarkConstruction(d.scope + '::/' + d.construction), true);
    for (const plan of Object.values(d.stages || { main: d.main })) {
      assert.deepEqual(landmarkModel(d.scope + '::/' + plan.model), { landmark: d, plan });
      assert.equal(isLandmarkModel(d.scope + '::/' + plan.model), true);
      assert.ok(!landmarkModel('some_mod::/' + plan.model));
      assert.equal(isLandmarkModel('some_mod::/' + plan.model), false);
    }
    if (!d.main) assert.deepEqual(Object.keys(d.stages), ['1', '2', '3', '4']);
  }
  assert.equal(landmarkModel('landmarks/hq/modules/hq_dome.mdl'), undefined);
  assert.equal(isLandmarkModel('landmarks/hq/modules/hq_dome.mdl'), false);
});

test('save construction levels survive publication; missing, invalid and zero levels keep the marker', async () => {
  const word = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const number = n => { const b = Buffer.alloc(8); b.writeDoubleLE(n); return b; };
  const string = s => Buffer.concat([word(Buffer.byteLength(s)), Buffer.from(s)]);
  const matrix = x => {
    const b = Buffer.alloc(64);
    [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, x, 35, 0, 1].forEach((v, i) => b.writeFloatLE(v, i * 4));
    return b;
  };
  const list = 256, q = list + 32 + 2 * 12;
  const terrain = Buffer.alloc(q + 2 * 8454);
  terrain.writeUInt32LE(0x2a2a6674); terrain.writeUInt32LE(604, 4);
  for (const at of [list - 8, list - 4, q - 28, q - 4]) terrain.writeUInt32LE(2, at);
  terrain.writeUInt32LE(1, list + 12);
  for (const at of [q, q + 8454]) terrain.writeUInt32LE(4225, at);
  const records = [];
  for (const [scope, path] of [['', lighthouse], [deluxe, tower]]) {
    for (const [i, level] of [1, 2, 3, 4, 0, undefined, 1.5, 5].entries()) {
      const params = level === undefined ? [word(0)] : [word(1), word(3), string('level'), word(2), number(level)];
      records.push(string(scope), string(path), ...params, matrix(40 * i));
    }
  }
  const save = Buffer.concat([terrain, ...records]);
  const map = await parseSave({ size: save.length, read: async (o, n) => save.subarray(o, o + n) });
  const sites = placedLandmarks(await decodeMap(await encodeMap(map)));
  assert.equal(sites.length, 16);
  for (const [i, p] of sites.entries()) {
    const n = i % 8, id = i < 8 ? 'lighthouse' : 'eiffel_tower';
    assert.equal(p.landmark.id, id);
    assert.equal(p.level, [1, 2, 3, 4, 0][n]);
    assert.deepEqual([p.x, p.y, ...p.axes], [40 * n, 35, 0, 1, -1, 0]);
    const svg = n < 3 ? 'stages/' + id + '-' + (n + 1) : 'svg/' + id;
    assert.equal(p.plan?.svg, n < 4 ? '/assets/landscape/' + svg + '.svg' : undefined);
  }
});

test('construction offset rotates once; placed matrices win only for the matching stage and site', () => {
  const path = 'landmarks/opera_house/opera_house.con';
  const model = 'landmarks/opera_house/opera_house_lvl1.mdl';
  const con = (x, level) => ({ path, x, y: 40, axes: [0, 1, -1, 0], level });
  const map = { fac: [con(10, 1), con(60, 1), con(120, 0), con(150, 2)], models: [model],
    instances: [[0, 59.81, 40, ...identity], [0, 120, 40, ...identity], [0, 150, 40, ...identity], [0, 200, 40, ...identity]] };
  const sites = placedLandmarks(map);
  assert.equal(sites.length, 5);
  assert.equal(sites[0].x, 9.8);
  assert.equal(sites[1].x, 59.81);
  assert.deepEqual(sites[1].axes, identity);
  assert.equal(sites[2].plan, undefined);
  assert.equal(sites[3].x, 149.75);
  assert.match(sites[3].plan.svg, /opera_house-2.svg$/);
  assert.equal(sites[4].plan, undefined);
});

test('HQ follows its saved main module slot; DLC height offsets project through the construction axes', () => {
  const main = 'landmarks/hq/modules/hq_main.module';
  const slot = ((100 * 200 + 101) * 20 * 4 + 1) * 4; // (1, 0), rotated 90 degrees
  const fac = [
    { path: 'landmarks/hq/headquarter.con', slots: [[slot, main]], x: 2, y: 3, axes: identity },
    { path: deluxe + '::/' + tower, x: 4, y: 9, axes: [1, 0, 0, .8, 0, .6], level: 2 },
  ];
  const [hq, eiffel] = placedLandmarks({ fac });
  assert.deepEqual([hq.x, hq.y, ...hq.axes], [10, 3, 0, 1, -1, 0]);
  assert.equal(hq.plan.svg, '/assets/landscape/svg/hq.svg');
  assert.equal(eiffel.y, 9 + .6 * .85);
});

test('model-only HQ keeps its main plan while model-only staged landmarks stay marker-only', () => {
  const map = {
    fac: [],
    models: ['landmarks/hq/modules/hq_main.mdl', 'landmarks/opera_house/opera_house_lvl1.mdl'],
    instances: [
      [0, 12, 34, ...identity],
      [1, 56, 78, ...identity],
    ],
  };
  const [hq, opera] = placedLandmarks(map);
  assert.equal(hq.landmark.id, 'hq');
  assert.equal(hq.plan, hq.landmark.main);
  assert.equal(hq.plan.svg, '/assets/landscape/svg/hq.svg');
  assert.equal(opera.landmark.id, 'opera_house');
  assert.equal(opera.plan, undefined);
});

test('HQ assembly uses its construction frame even when the main slot is offset', async () => {
  const pack = await import('../dist/node/viewer/generated/hq-layout.js');
  const main = 6432000, dome = 6496096, roofFlag = 6432224;
  const modules = [[main, 'hq_main'], [dome, 'hq_dome'], [roofFlag, 'hq_flag_roof_l']]
    .map(([slot, name]) => [slot, '::/landmarks/hq/modules/' + name + '.module']);
  const layout = pack.resolveLayout(modules, pack.modules, { models: pack.models });
  for (const [id, y] of [[dome, 8], [roofFlag, -2]]) {
    assert.deepEqual(layout.slots.find(slot => slot.id === id).install.slice(12, 15), [0, y, 15]);
  }
  const fac = { x: 10, y: 20, axes: [0, 1, -1, 0], path: 'landmarks/hq/headquarter.con',
    slots: [[main + 320, modules[0][1]]] };
  const [site] = placedLandmarks({ fac: [fac] });
  assert.deepEqual([site.x, site.y], [10, 28]);
  assert.equal(site.hqSite, fac);
});
