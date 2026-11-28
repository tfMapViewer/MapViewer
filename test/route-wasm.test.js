import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {openRoutingMap} from '../dist/node/routing/browser.mjs';
import {packWater} from '../dist/node/routing/free-input.mjs';
import {resolveLandPath} from '../dist/node/routing/land-path.mjs';

const wasm=await WebAssembly.compile(readFileSync(new URL('../dist/node/routing/tf3_routing.wasm',import.meta.url)));
test('a single map instance retains its rail, road, and water networks',async()=>{
  const map=await openRoutingMap(wasm,{
    railRows:[1,1,2,384,10,20,1,0,0,0,10,0,1,0,1,0],
    streetRows:[-33,3,4,8,30,20,0,-1],
    water:packWater({w:16,h:16,left:0,top:128,depthDm:new Uint16Array(256).fill(20)})
  });
  const first=map.rail.find(1,2,128);
  assert.deepEqual(map.street.find(3,4,8),[-33]);
  assert.equal(map.street.find(4,3,8),null);
  const from={gate:1,end:[16,112],surface:[16,112],heading:[1,0],stripLength:0,taxiLength:0};
  const to={...from,gate:2,end:[112,16],surface:[112,16],heading:[-1,0]};
  assert.deepEqual(map.free.find(1024,[from],[to]).gates,[1,2]);
  const water=map.free.waterPath([from.end,to.end],true);
  assert.deepEqual(water.xy.slice(0,2),from.end);
  assert.deepEqual(water.xy.slice(-2),to.end);
  assert.equal(map.free.find(8192,[from],[to]).profile,'helicopter');
  assert.equal(map.free.find(2048,[from],[to],[],355).radiusSource,'other-leg');
  assert.deepEqual(first,[1]);
  assert.deepEqual(map.rail.find(1,2,128),first);
});
test('land resolver restores reversed endpoints and paired lane gaps',()=>{
  const data=[{from:5,to:6},{from:10,to:11}];
  const edges=resolveLandPath([1,-2],(_,i)=>data[i]);
  assert.deepEqual(edges.map(e=>[e.from,e.to,e.reverse,!!e.laneGap]),[[5,6,false,false],[11,10,true,true]]);
  assert.equal(resolveLandPath(null,()=>{}),null);
});

test('station candidate probing propagates the original paging failure', async () => {
  const {readStations} = await import('../dist/node/parser/routing/stations.js');
  const {StoreError} = await import('../dist/node/parser/raw-store.js');
  const failure = new StoreError('read');
  const context = {
    names: {type: 10}, counts: new Map([[29,1],[26,1]]),
    ents: {n:3, live: () => true, types: id => [id === 1 ? 29 : 26], get: () => 0},
    idSlots: type => new Map([[0, type === 29 ? 1 : 2]]),
    tables: type => [[type === 29 ? 0 : 100, 1]],
    U: p => { if (p === 100) throw failure; return p === 0 ? 1 : 2; },
    size: 256,
  };
  assert.throws(() => readStations([{stops:[{id:1, station:0, terminal:0}]}],context), e => e === failure);
});

test('paged table index includes unaligned headers and free lists crossing a page', async () => {
  const {componentPositions} = await import('../dist/node/parser/component-index.js');
  const {PAGE, memoryStore} = await import('../dist/node/parser/raw-store.js');
  const bytes = Buffer.alloc(PAGE+128,0xff);
  const first = 13, cross = PAGE-1;
  for (const start of [first,cross]) [15,2,0,3,4].forEach((v,i)=>bytes.writeUInt32LE(v,start+4*i));
  const store = memoryStore(); store.append(bytes); store.finish();
  const positions = componentPositions(store,new Map([[15,2]]),p=>bytes.readUInt32LE(p),()=>[]);
  assert.deepEqual([...positions(15)],[first,cross]);
});

test('dense table candidates fall back to scanning only the affected page', async () => {
  const {componentPositions} = await import('../dist/node/parser/component-index.js');
  const {PAGE, memoryStore} = await import('../dist/node/parser/raw-store.js');
  const bytes = Buffer.alloc(PAGE + 128, 0xff);
  const starts = Array.from({length: 130}, (_, i) => i * 16);
  starts.push(PAGE + 7);
  for (const start of starts) [17, 0, 1].forEach((v, i) => bytes.writeUInt32LE(v, start + 4*i));
  const store = memoryStore(); store.append(bytes); store.finish();
  const scans = [];
  function* hits(byte, from, to) {
    scans.push([from, to]);
    for (let p = bytes.indexOf(byte, from); p >= 0 && p < to; p = bytes.indexOf(byte, p+1)) yield p;
  }
  const positions = componentPositions(store, new Map([[17,1]]), p => bytes.readUInt32LE(p), hits);
  assert.deepEqual([...positions(17)], starts);
  assert.deepEqual(scans, [[0,PAGE]]);
});
