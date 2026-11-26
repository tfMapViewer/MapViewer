import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { packShoreTile, indexShoreTiles, cellMask, SIDE } from '../dist/node/shared/shore4.js';
import { decodeMap, encodeMap, PayloadError } from '../dist/node/shared/mapdata.js';
import { packMapBytes, unpackMapBytes } from '../dist/node/shared/map-compression.js';
import { parseSave } from '../dist/node/parser/parse.js';
import { coastPixels, fadeBetween } from '../dist/node/viewer/terrain.js';

test('shore geometry fades in continuously between overview and detail', () => {
  const detail = z => fadeBetween(z, .1, .22);
  assert.equal(detail(.1), 0);
  assert.ok(detail(.11) > 0 && detail(.11) < .03);
  assert.ok(Math.abs(detail(.16) - .5) < 1e-9);
  assert.equal(detail(.22), 1);
});

test('shore fills use adjacent measured samples on each side of the waterline', () => {
  const t = { w: 4, h: 2, pixels: Uint8Array.of(0, 0, 4, 4, 0, 0, 4, 4),
    depthDm: Uint16Array.of(270, 300, 0, 0, 270, 300, 0, 0) };
  // A distinct test colour per bin makes a false zero-depth edge immediately visible.
  const palette = Uint32Array.from({ length: 301 }, (_, i) => i + 1000);
  const side = 8, out = new Uint32Array(side * side);
  coastPixels(t, 0, 0, side, palette, true, out, 42);
  assert.deepEqual([...out.slice(2*side+2, 2*side+6)], [1270, 1300, 1300, 42]);
  coastPixels(t, 0, 0, side, palette, false, out);
  assert.deepEqual([...out.slice(2*side+3, 2*side+6)], [1003, 1003, 1003]);
});

test('4 m shoreline respects the water datum, sample axes and tile boundary', async () => {
  // Two adjacent 256 m tiles. Both have an east-west shore between rows
  // 15 and 16, one quarter of the way up from the lower sample.
  const list = 256, count = 2, q = list + 32 + count * 12;
  const save = Buffer.alloc(q + count * 8454);
  save.writeUInt32LE(0x2a2a6674); save.writeUInt32LE(604, 4);
  const p = 100;
  save.writeUInt32LE(2, p - 12); save.writeUInt32LE(1, p - 8);
  save.writeFloatLE(4, p); save.writeFloatLE(4, p + 4); save.writeFloatLE(.05, p + 8);
  save.writeFloatLE(-100, p + 16); save.writeFloatLE(10, p + 20); // raw waterline ~2200
  for (const i of [list - 8, list - 4, q - 28, q - 4]) save.writeUInt32LE(2, i);
  save.writeUInt32LE(1, list + 12);
  for (let j = 0; j < count; j++) {
    const pos = q + j * 8454;
    save.writeUInt32LE(4225, pos);
    for (let i = 0; i < SIDE * SIDE; i++) save.writeUInt16LE(Math.floor(i / SIDE) < 15 && j === 1 ? 1590 : Math.floor(i / SIDE) <= 15 ? 2190 : 2230, pos + 4 + i * 2);
  }
  const source = { size: save.length, read: async (i, n) => save.subarray(i, i + n) };
  const map = await parseSave(source), t = map.terrain;
  assert.equal(t.pixels[31 * t.w], 0);
  const tiles = indexShoreTiles(t.shore4, t);
  assert.equal(tiles.size, 2);
  for (const tile of tiles.values()) {
    assert.equal(tile.cells.length, 64 * 6);
    assert.equal(cellMask(tile.mask, 0, 48), 3);
    assert.deepEqual([...tile.cells.slice(0, 6)], [0, 12, 0, 191, 0, 64]);
  }
  const encoded = await encodeMap(map);
  assert.equal(gunzipSync(encoded).readUInt32LE(4), 4);
  assert.equal(t.depthDm[31 * t.w], 5); // 0.5 m below the saved water surface
  assert.equal(t.depthDm[31 * t.w + 32], 305); // same shore distance, second tile is 30.5 m deep
  assert.equal(t.depthDm[0], 0);
  const { depthDm, ...v2Terrain } = t;
  const v2 = await encodeMap({ ...map, terrain: v2Terrain });
  assert.equal(gunzipSync(v2).readUInt32LE(4), 4);
  assert.deepEqual((await decodeMap(v2)).terrain, v2Terrain);
  const truncated = gunzipSync(encoded).subarray(0, -2);
  await assert.rejects(decodeMap(truncated), PayloadError);
  assert.deepEqual((await decodeMap(encoded)).terrain, t);
  const broken = gunzipSync(encoded);
  broken.writeUInt16LE(65535, broken.length - t.shore4.length);
  await assert.rejects(decodeMap(broken), PayloadError);

  // Standalone type-14 blocks store the same tiles in row-major order around world zero.
  const standalone = Buffer.from(save);
  standalone.fill(0, list - 8, q - 4);
  standalone.writeUInt32LE(14, q - 20);
  const standaloneSource = { size: standalone.length, read: async (i, n) => standalone.subarray(i, i + n) };
  const centered = (await parseSave(standaloneSource)).terrain;
  assert.deepEqual(centered, { ...t, left: -256, top: 128 });
  standalone.writeUInt32LE(3, p - 12); // tile count must agree with the declared dimensions
  await assert.rejects(parseSave(standaloneSource), /无法读取地图地形/);

  // An unrecognised terrain header follows the legacy overview path.
  save.writeFloatLE(5, p);
  const legacy = await parseSave(source);
  assert.equal(legacy.terrain.shore4, undefined);
  const old = await encodeMap(legacy);
  assert.equal(gunzipSync(old).readUInt32LE(4), 4);
  assert.equal((await decodeMap(old)).terrain.shore4, undefined);
  for (const modern of [old, v2, encoded]) {
    const original = unpackMapBytes(gunzipSync(modern));
    assert.deepEqual(await decodeMap(original), await decodeMap(modern));
  }
});

test('shoreline keeps isolated islands and uses the mean height for saddle cells', () => {
  const heights = new Uint16Array(SIDE * SIDE);
  assert.equal(packShoreTile(0, heights, 10), null);
  heights[0] = 30; heights[SIDE + 1] = 30;
  const bytes = packShoreTile(0, heights, 10);
  const { mask, cells } = indexShoreTiles(bytes, { w: 32, h: 32 }).get(0);
  assert.equal(cellMask(mask, 0, 63), 10);
  assert.equal(cellMask(mask, 1, 62), 8);
  const at = cells.findIndex((_, i) => i % 6 === 0 && (cells[i] + ((cells[i + 1] & 127) << 8)) === 63 * 64);
  assert.ok(at >= 0 && (cells[at + 1] & 128));
});

test('v4 migration preserves every serialized byte, including unknown metadata and extreme depths', async () => {
  for (const layout of [1, 2, 3]) {
    const meta = { format: layout, edgeCount: 0, future: '保留', terrain: { w: 3, h: 3, shore4Bytes: 0 } };
    const json = Buffer.from(JSON.stringify(meta));
    const start = 12 + 4 * Math.ceil(json.length / 4);
    const pixels = [255, 0, 0, 0, 150, 0, 255, 32, 0];
    const depths = [65535, 0, 65534, 2, 32768];
    const bytes = Buffer.alloc(start + pixels.length + (layout === 3 ? depths.length * 2 : 0), 0x55);
    bytes.write('TF3M'); bytes.writeUInt32LE(layout, 4); bytes.writeUInt32LE(json.length, 8);
    json.copy(bytes, 12); bytes.set(pixels, start);
    if (layout === 3) depths.forEach((v, i) => bytes.writeUInt16LE(v, start + pixels.length + 2 * i));
    assert.ok(bytes.equals(unpackMapBytes(packMapBytes(bytes))));

    const mismatch = Buffer.from(bytes);
    mismatch.writeUInt32LE(layout === 3 ? 1 : layout + 1, 4);
    await assert.rejects(decodeMap(mismatch), PayloadError);
  }
});
