import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPoints, facilityKind } from '../dist/node/viewer/map-view.js';
import { decodeMap, encodeMap } from '../dist/node/shared/mapdata.js';
import { languages, loadResourceLanguage, resourceKey, labelText } from '../dist/node/viewer/resource-names.js';

const mission = 'urbangames_campaign_mission_04';
const food = 'industries/food_factory/food_factory.con';
const pharmacy = mission + '::/industries/pharmacy/pharmacy.con';
const zh = await loadResourceLanguage('zh_CN');

test('resource labels use the requested dictionary, explicit scope and active packages', async () => {
  for (const code of Object.keys(languages)) assert.ok((await loadResourceLanguage(code)).messages[resourceKey(food)]);
  assert.equal(labelText(zh, resourceKey(food)), '罐头工厂');
  assert.equal(labelText(await loadResourceLanguage('en'), resourceKey(food)), 'Canning Factory');
  const quarry = 'industries/quarry/quarry.con', packages = ['urbangames_campaign_mission_02'];
  assert.equal(resourceKey(quarry), null);
  assert.equal(resourceKey(quarry, []), resourceKey('base::/' + quarry));
  assert.notEqual(resourceKey(quarry, packages), resourceKey('base::/' + quarry, packages));
  assert.equal(resourceKey('custom_mod::/' + quarry, packages), null);
  assert.equal(resourceKey('buildings/hotels/hotels.con', [mission, 'urbangames_campaign_mission_08']), null);
  assert.equal(labelText(zh, resourceKey('base::/cargos/beverages/beverages.cargo')), '饮料');
  const station = resourceKey('stations/rail/modular_station/modular_station.con');
  assert.equal(labelText(zh, station), null);
  assert.equal(labelText(zh, station, { townName: '我的城' }), '我的城 车站');
});

test('saved names, scoped mission entity IDs and resource types survive publishing and language changes', async () => {
  const fac = [
    { path: food, name: 'My factory' }, { path: pharmacy, entityId: 22626, name: 'My pharmacy' },
    { path: pharmacy, entityId: 22626 }, { path: 'new_mod::/industries/works/works.con' },
    { path: 'industries/quarry/quarry.con', baseResource: true },
  ].map(f => ({ ...f, axes: [1, 0, 0, 1], slots: [], x: 1, y: 2 }));
  const input = { version: 605, packages: [mission], terrain: { w: 1, h: 1, left: 0, top: 8, pixels: Uint8Array.of(1) },
    fac, edges: [], cities: [{ name: 'My town', x: 0, y: 0 }] };
  const map = await decodeMap(await encodeMap(input));
  const points = buildPoints(map, zh);
  assert.equal(facilityKind(points[0]), '罐头工厂');
  assert.deepEqual(points.map(p => p.name), ['My factory', 'My pharmacy', '贝塞耳药房', 'works', '采石场', 'My town']);
  assert.equal(points[1].missionName, '贝塞耳药房');
  assert.equal(map.fac[4].baseResource, true);
  for (const packages of [[], ['urbangames_campaign_mission_03'], [mission, 'urbangames_campaign_mission_01']]) {
    assert.equal(buildPoints({ ...map, packages }, zh)[2].name, 'pharmacy');
  }
  assert.equal(buildPoints(map, await loadResourceLanguage('en'))[2].name, 'Bethel Pharmacy');
  assert.equal(map.fac[2].name, undefined);
});

test('unnamed transport facilities use their type when the town name is unavailable', () => {
  const station = 'stations/rail/modular_station/modular_station.con';
  const fac = [{ path: station }, { path: 'warehouses/warehouse.con' },
    { path: 'custom_mod::/' + station }, { path: station, name: 'modular_station' }];
  for (const dictionary of [undefined, zh]) {
    const points = buildPoints({ fac, cities: [], packages: [] }, dictionary);
    assert.deepEqual(points.map(p => p.name), ['火车站', '仓库', '火车站', 'modular_station']);
  }
});
