import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { LaneWriter, readLanes, shapePoint, checkNetworkFacts } from '../dist/node/shared/network-facts.js';
import { decodeMap, encodeMap } from '../dist/node/shared/mapdata.js';
import { collectSave } from '../dist/node/parser/parse.js';
import { memoryStore } from '../dist/node/parser/raw-store.js';
import { prepareRouting, calculateSavedRoutes } from '../dist/node/routing/network.mjs';
import { readSnapshot, snapshotMap } from '../dist/node/shared/local-preview.js';

test('lane blocks retain field precision, sparse identities, curve types and ordering', () => {
  const writer = new LaneWriter(),
    lanes = [];
  for (let i = 0; i < 300; i++) {
    const kind = i % 4,
      size = [4, 5, 8, 9][kind];
    const e = {
      entity: 100000 + i,
      index: 7,
      from: 2 ** 36 + i,
      to: 2 ** 35 + i,
      modes: 384,
      len: Math.fround(1.7),
      limit: 20,
      curve: 12,
      opposite: i % 2 ? -1 : 0,
      kind,
      forwardOnly: !!(i % 2),
      shape: Array.from({ length: size }, (_, j) => Math.fround((i - j) / 9)),
    };
    writer.write(e);
    lanes.push(e);
  }
  assert.deepEqual([...readLanes(writer.finish())], lanes);
  assert.deepEqual(shapePoint(0, [2, 3, 8, 11], 0.5), [5, 7]);
  assert.throws(() => [...readLanes(writer.finish().slice(0, -4))]);
});

const sample = new URL('../data/promo-saves/berlin-brandenburg.sav', import.meta.url);
test(
  'a line-free save supports an independent new query after releasing the raw store',
  { skip: !existsSync(sample) && 'sample missing' },
  async () => {
    const input = await readFile(sample),
      store = memoryStore();
    const map = await collectSave(
      { size: input.length, read: async (p, n) => input.subarray(p, p + n) },
      undefined,
      { store }
    );
    store.page = () => {
      throw Error('raw page accessed after collection');
    };
    assert.equal(map.routes, undefined);
    assert.equal(map.routingFacts.lines.length, 0);
    const restored = await readSnapshot(snapshotMap(map));
    const share = await decodeMap(await encodeMap(restored), { verifyNetwork: true });
    assert.deepEqual(share.routingFacts, map.routingFacts);
    const session = await prepareRouting(share);
    assert.deepEqual(session.existingLines().lines, []);
    const q = { from: 345243651, to: 321257474, modes: 8 };
    const path = session.query(q);
    assert.equal(path.status, 'ok');
    assert.ok(path.keys.length && path.xy.length >= 4);
    assert.deepEqual(session.query(q), path);
    assert.equal(session.query({ ...q, from: 2 ** 50 }).status, 'missing');
    assert.throws(() => checkNetworkFacts({ ...share.routingFacts, strips: [[1, 0, 0, [2 ** 48]]] }, true));
  }
);

test('the shared page scan detects a building tag split between two pages', async () => {
  const {componentPositions} = await import('../dist/node/parser/component-index.js');
  const {PAGE} = await import('../dist/node/parser/raw-store.js');
  const bytes = Buffer.alloc(PAGE+48, 0xff), p = PAGE-9;
  bytes.writeUInt32LE(2,p+8); bytes[p+16]=0; bytes.writeUInt32LE(3,p+17);
  const store=memoryStore(); store.append(bytes);store.finish();
  const positions=componentPositions(store,new Map([[3,1]]),i=>bytes.readUInt32LE(i),()=>[]);
  const buildings=[];
  for(let i=0;i<store.pageCount;i++) positions.indexPage(i,store.page(i),(offset,count)=>buildings.push([offset,count]));
  assert.deepEqual(buildings,[[p,3]]);
});

test('prepareRouting rejects missing strip/journey edge refs consistently and handles optional warnings', async () => {
  const writer = new LaneWriter();
  writer.write({
    entity: 1,
    index: 0,
    from: 65536,
    to: 65537,
    modes: 384,
    len: 100,
    limit: 20,
    curve: 20,
    opposite: -1,
    kind: 0,
    forwardOnly: false,
    shape: [0, 0, 100, 0],
  });
  const baseFacts = {
    v: 1,
    lanes: writer.finish(),
    labels: [],
    groups: [[10, [100]], [20, [200]]],
    terminals: [[100, [65536]], [200, [65537]]],
    positions: [[65536, 0, 0], [65537, 100, 0]],
    streets: [],
    signals: [],
    strips: [],
    lines: [{
      id: 1,
      name: '测试线',
      color: '#ff0000',
      modes: 384,
      stops: [
        { id: 10, name: 'A站', station: 0, terminal: 0, x: 0, y: 0, platform: [0, 0] },
        { id: 20, name: 'B站', station: 0, terminal: 0, x: 100, y: 0, platform: [100, 0] },
      ],
    }],
    journeys: [],
  };
  const baseMap = {
    version: 605,
    date: '1990-01-01',
    sourceSha256: '0'.repeat(64),
    terrain: { w: 16, h: 16, left: 0, top: 128, pixels: new Uint8Array(256).fill(20) },
    edges: [],
    cities: [],
    fac: [],
    routingFacts: baseFacts,
  };
  await calculateSavedRoutes(baseMap);
  assert.equal(baseMap.routes.lines.length, 1);
  assert.equal(baseMap.routes.lines[0].legs[0].estimate.xy.length >= 4, true);
  // Repeated prepareRouting reuses cached Wasm module cleanly.
  const session = await prepareRouting(baseMap);
  assert.equal(session.query({ from: 65536, to: 65537, modes: 128 }).status, 'ok');
  // Corrupted strip or journey edge refs fail fast across both verifyNetwork and replay decode+prepareRouting.
  const corruptStripMap = { ...baseMap, routingFacts: { ...baseFacts, strips: [[100, 1, 65536, [9999999]]] } };
  const corruptBytes = await encodeMap(corruptStripMap);
  await assert.rejects(() => decodeMap(corruptBytes, { verifyNetwork: true }), /地图路网数据损坏/);
  await assert.rejects(
    async () => prepareRouting(await decodeMap(corruptBytes, { loadCachedRoutes: false })),
    /地图路网数据损坏/,
  );
  await assert.rejects(
    () => prepareRouting({ ...baseMap, routingFacts: { ...baseFacts, journeys: [[1, 1, false, [9999999]]] } }),
    /地图路网数据损坏/,
  );
});
