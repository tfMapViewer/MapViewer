import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyGround, groundPerimeter } from '../dist/node/parser/site-ground.js';

test('ground mesh follows boundary indices and omits unused or interior vertices', () => {
  // An unused vertex (3) and an interior vertex (2) interrupt the stored perimeter.
  const triangles = [4, 0, 2, 0, 5, 2, 5, 1, 2, 1, 4, 2];
  assert.deepEqual(groundPerimeter(6, triangles.length, i => triangles[i]), [0, 4, 1, 5]);
  const reversed = [0, 3, 2, 0, 2, 1];
  assert.deepEqual(groundPerimeter(4, reversed.length, i => reversed[i]), [0, 1, 2, 3]);
  const islands = [0, 1, 2, 3, 4, 5];
  assert.equal(groundPerimeter(6, islands.length, i => islands[i]), undefined);
});

test('read surface fills only for the construction that owns them', () => {
  const mine = { industry: 'quarry', field: true };
  assert.equal(classifyGround(mine, 'industries/quarry/quarry_module_03.gtex').surface, 'stone');
  const rail = { group: 'stations/rail' };
  assert.equal(classifyGround(rail, 'terrain/materials/gravel_03/gravel_03.gtex').surface, 'gravel');
  assert.equal(classifyGround(rail, 'infrastructure/shared/hole.gtex'), undefined);
  assert.equal(classifyGround(mine, 'infrastructure/shared/none.gtex'), undefined);
});
