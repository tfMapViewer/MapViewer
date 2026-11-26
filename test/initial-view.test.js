import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MapView } from '../dist/node/viewer/map-view.js';

function camera(w, h, cities, width, height, mode = 'initial') {
  const terrain = { w, h, left: -w * 4, top: h * 4 };
  const view = { map: { terrain, cities }, bounds: () => ({ width, height }), draw() {} };
  MapView.prototype.fit.call(view, mode);
  return [view.cx, view.cy, view.z];
}

const cities = [
  { x: 0, y: 2800, population: 100, buildings: 10 },
  { x: 0, y: -2800, population: 10, buildings: 100 },
];
test('opening a rectangular map keeps its centre until the largest city needs room', () => {
  const [x, y, z] = camera(100, 800, cities, 900, 600);
  assert.equal(x, 0);
  assert.equal(z, 900 / 800);
  assert.ok(Math.abs((cities[0].y - y) * z) <= 201);
  assert.deepEqual(camera(100, 800, [{ ...cities[0], y: 20 }], 900, 600), [0, 0, z]);
  assert.deepEqual(camera(100, 800, [], 900, 600), [0, 0, z]);
  assert.deepEqual(camera(800, 800, cities, 900, 600), [0, 0, 900 / 6400]);
  const legacy = cities.map(({ population, ...city }) => city);
  assert.equal(camera(100, 800, legacy, 900, 600)[1], -y);
});

test('the opening crop respects map edges on mobile and manual fit modes keep their centre', () => {
  const edge = [{ x: 3199, y: 100, population: 12 }];
  const [x, y, z] = camera(800, 100, edge, 400, 800);
  assert.equal(x + 200 / z, 3200);
  assert.equal(y, 0);
  assert.deepEqual(camera(800, 100, edge, 400, 800, 'cover'), [0, 0, 1]);
  assert.deepEqual(camera(800, 100, edge, 400, 800, 'contain'), [0, 0, 400 / 6400]);
});
