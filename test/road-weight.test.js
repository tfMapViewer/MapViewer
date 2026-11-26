import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { roadWeight } from '../dist/node/viewer/map-view.js';

test('overview roads reflect the saved template width and motor-vehicle speed', async () => {
  const { routes } = JSON.parse(await readFile(new URL('../public/assets/catalog.json', import.meta.url)));
  const plan = id => routes['infrastructure/street/' + id + '.street_template'];
  const small = plan('town/town_new_small'), medium = plan('town/town_new_medium'), wide = plan('town/town_new_large');
  const highway = plan('highway/highway_new_small');
  assert.ok(roadWeight(small) < roadWeight(medium) && roadWeight(medium) < roadWeight(wide));
  assert.ok(highway.width < small.width && roadWeight(highway) > roadWeight(small));
  assert.equal(roadWeight(undefined), 1);
});
