import test from 'node:test';
import assert from 'node:assert/strict';
import { roadJunctions } from '../dist/node/viewer/road-junctions.js';

test('a saved node joins offset carriageways but leaves a crossing at another level alone', () => {
  const previous = globalThis.Path2D;
  globalThis.Path2D = class { moveTo() {} lineTo() {} closePath() {} };
  try {
    const wide = [0,-80,0,0,0,80,0,80,0,0,'wide'];
    const narrow = [0,0,2.5,80,2.5,80,0,80,0,0,'narrow'];
    const crossing = [0,0,0,0,80,0,80,0,80,0,'wide'];
    const routes = Object.fromEntries([['wide',23],['narrow',18]].map(([id,width]) =>
      [id,{width,bands:[[0,width,'black']],lines:[[.15,'white',.3,null]]}]));
    const {curves,patches} = roadJunctions({edges:[wide,narrow,crossing],roadNodes:[1,2,2,3,4,5]},routes);
    assert.equal(patches.size,1);
    assert.equal(curves.size,2);
    assert.ok(curves.get(wide)[3] < 0 && curves.get(narrow)[1] > 0);
    assert.equal(curves.has(crossing),false);
    assert.equal(patches.get(wide)[0].lines.length,1);
    assert.equal(roadJunctions({edges:[wide,narrow]},routes).patches.size,0);
  } finally { if (previous) globalThis.Path2D=previous; else delete globalThis.Path2D; }
});
