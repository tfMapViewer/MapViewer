import { test } from 'node:test';
import assert from 'node:assert/strict';
import { snapshotMap, readSnapshot } from '../dist/node/shared/local-preview.js';

test('refresh keeps parser geometry and optional terrain arrays at native precision', async () => {
  const map = {
    edges: [[1, 4.137412, -5.918273]], fac: [{ x: 901.793862, axes: [.12345678, .999999] }],
    terrain: { w: 2, h: 1, left: -8, top: 4, pixels: Uint8Array.of(0, 200) },
  };
  assert.deepEqual(await readSnapshot(snapshotMap(map)), map);
  map.terrain.depthDm = Uint16Array.of(4027, 0);
  map.terrain.shore4 = new Uint8Array();
  assert.deepEqual(await readSnapshot(snapshotMap(map)), map);
});
