// Paged raw store: the OPFS-style backing file must return exactly the bytes the memory store keeps,
// with a bounded cache, and the parser must produce identical output through either store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { SavePageIndex } from '../dist/node/parser/scan-index.js';
import { memoryStore, pagedFileStore, PAGE, StoreError } from '../dist/node/parser/raw-store.js';
import { parseSave, SCAN_ANCHORS } from '../dist/node/parser/parse.js';
import { encodeMap } from '../dist/node/shared/mapdata.js';

function memoryFile(capacity, maxTransfer = Infinity) {
  const bytes = new Uint8Array(capacity);
  let size = 0;
  const f = {
    reads: 0,
    write(buffer, { at }) {
      const n = Math.min(buffer.length, maxTransfer);
      size = Math.max(size, at + n);
      bytes.set(buffer.subarray(0, n), at);
      return n;
    },
    read(buffer, { at }) {
      f.reads++;
      const n = Math.max(0, Math.min(buffer.length, size - at, maxTransfer));
      buffer.set(bytes.subarray(at, at + n));
      return n;
    },
    get size() { return size; },
  };
  return f;
}

test('paged store returns the same zero-padded pages as memory, within its cache bound', () => {
  const total = 2 * PAGE + 12345;
  const data = new Uint8Array(total);
  for (let i = 0; i < total; i++) data[i] = (i * 2654435761) >>> 24;
  const mem = memoryStore(), file = memoryFile(total), paged = pagedFileStore(file, 2);
  // Odd chunk sizes cross page boundaries.
  for (let i = 0; i < total; i += 777_777) {
    const chunk = data.subarray(i, i + 777_777);
    mem.append(chunk); paged.append(chunk);
  }
  mem.finish(); paged.finish();
  assert.equal(file.size, total);
  assert.equal(paged.size, total);
  assert.equal(paged.pageCount, mem.pageCount);
  for (const p of [0, 1, 2, 0, 2, 1]) assert.deepEqual(paged.page(p), mem.page(p));
  assert.equal(paged.page(3), undefined);
  assert.equal(paged.page(-1), undefined);
  const s = paged.stats();
  assert.ok(s.peakCachedPages <= 2);
  assert.equal(s.storedBytes, total);
  assert.equal(s.readBytes, 4 * PAGE + 12345); // one partial tail read after eviction
  assert.ok(s.cacheMisses >= 3 && s.readCalls === file.reads);
});

test('short OPFS reads and writes preserve offsets across page boundaries', () => {
  const source = new Uint8Array(PAGE + 17);
  for (let i = 0; i < source.length; i++) source[i] = i % 251;
  const paged = pagedFileStore(memoryFile(source.length, 333333), 2);
  paged.append(source);
  paged.finish();
  assert.deepEqual(paged.page(0), source.subarray(0, PAGE));
  assert.deepEqual(paged.page(1).subarray(0, 17), source.subarray(PAGE));
  assert.ok(paged.stats().readCalls > 1 && paged.stats().writeCalls > 2);
});

test('paged store reports failed writes as storage errors', () => {
  const store = pagedFileStore({ write: () => 0, read: () => 0 }, 2);
  assert.throws(() => store.append(new Uint8Array(PAGE)), StoreError);
});

const samples = [
  process.env.TF3_SAMPLE_UK || new URL('../data/promo-saves/uk.sav', import.meta.url),
  process.env.TF3_SAMPLE_585 || new URL('../data/promo-saves/tutorial.sav', import.meta.url),
];
for (const sample of samples) {
  test(`parser output is identical through the paged store: ${String(sample).split('/').pop()}`, { skip: !existsSync(sample) && 'sample missing' }, async () => {
    const fh = await open(sample, 'r');
    const { size } = await fh.stat();
    const source = { size, async read(o, n) { const b = new Uint8Array(n); await fh.read(b, 0, n, o); return b; } };
    try {
      const a = await parseSave(source);
      const file = memoryFile(a.rawSize);
      const store = pagedFileStore(file, 16);
      const b = await parseSave(source, () => {}, {
        spill: { threshold: PAGE + 13, maxRawBytes: a.rawSize, open: async () => store },
      });
      assert.deepEqual(b, a);
      assert.deepEqual(await encodeMap(b), await encodeMap(a));
      assert.ok(store.stats().peakCachedPages <= 16);
    } finally { await fh.close(); }
  });
}

test('rejects impossible sync handle transfer counts at the failing operation', () => {
  const badWrite = pagedFileStore({ write: () => 4294967288, read: () => 0 });
  assert.throws(() => badWrite.append(new Uint8Array(PAGE)), /storage write failed/);
  const badRead = pagedFileStore({ write: b => b.length, read: () => PAGE + 1 });
  badRead.append(new Uint8Array(PAGE));
  badRead.finish();
  assert.throws(() => badRead.page(0), /storage read failed/);
});

test('an unavailable spill store keeps the original guard and tries opening only once', async () => {
  const bytes = new Uint8Array(3 * 2 ** 20);
  new DataView(bytes.buffer).setUint32(0, 0x2a2a6674, true);
  const source = { size: bytes.length, read: async (at, n) => bytes.subarray(at, at + n) };
  let attempts = 0;
  await assert.rejects(parseSave(source, () => {}, {
    maxRawBytes: 2 ** 21,
    spill: { threshold: 1, maxRawBytes: 2 ** 23, open: async () => { attempts++; } },
  }), /超过读取上限/);
  assert.equal(attempts, 1);
});

test('page index retains complete signatures, cross-page prefixes and owns its anchor order', () => {
  for (const anchor of SCAN_ANCHORS) {
    const bytes = Buffer.from(anchor, 'latin1');
    const index = new SavePageIndex(SCAN_ANCHORS);
    index.add(Uint8Array.of(255));
    assert.equal(index.mayContain(0, anchor), false);
    for (let n = 1; n <= bytes.length; n++) {
      index.add(Buffer.concat([Buffer.of(255), bytes.subarray(0, n)]));
      assert.equal(index.mayContain(n, anchor), true);
    }
    index.add(Buffer.concat([bytes.subarray(0, 1), Buffer.of(255)]));
    assert.equal(index.mayContain(bytes.length + 1, anchor), false);
  }
  const mutable = ['A', 'B'];
  const index = new SavePageIndex(mutable);
  index.add(Buffer.from('A'));
  mutable.reverse();
  assert.equal(index.mayContain(0, 'A'), true);
});

const reader = bytes => ({ size: bytes.length, read: async (offset, n) => bytes.subarray(offset, offset + n) });

test('package text decoding propagates an actual storage read error', async () => {
  const raw = Buffer.alloc(96);
  raw.writeUInt32LE(0x2a2a6674);
  raw.writeUInt32LE(605, 4);
  raw.writeUInt32LE(1, 40); // empty settings table, one package
  raw.writeUInt32LE(4, 44);
  raw.write('base', 48);
  const store = memoryStore(), page = store.page;
  const fault = new StoreError('read');
  let reads = 0;
  store.page = index => { if (++reads === 2) throw fault; return page(index); };
  await assert.rejects(parseSave(reader(raw), undefined, { store }), error => error === fault);
});

test('package Lua table crossing a page cannot suppress a backing read error', async () => {
  const raw = Buffer.alloc(PAGE + 100);
  raw.writeUInt32LE(0x2a2a6674);
  raw.writeUInt32LE(605, 4);
  raw.writeUInt32LE(3, 36);
  let pos = 40;
  for (let i = 0; i < 5; i++) {
    raw.writeUInt32LE(3, pos); raw.writeUInt32LE(850000, pos + 4);
    pos += 850008;
    if (pos > PAGE) break;
  }
  const store = memoryStore(), page = store.page;
  const fault = new StoreError('read');
  store.page = index => { if (index === 1) throw fault; return page(index); };
  await assert.rejects(parseSave(reader(raw), undefined, { store }), error => error === fault);
});

test('high-ratio output stops at the resident threshold and resumes across a partial page', async () => {
  const raw = Buffer.alloc(PAGE * 2 + 37, 73);
  raw.writeUInt32LE(0x2a2a6674);
  raw.writeUInt32LE(590, 4); // deliberately unsupported; reaching validation requires complete decompression
  raw.writeUInt32LE(0x12345678, PAGE - 2);
  // A Zstandard frame made of literal and run-length blocks, all fitting in one input push.
  const parts = [Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0, 0x38])];
  function block(at, end, repeat, last = false) {
    while (at < end) {
      const n = Math.min(131072, end - at), header = Buffer.alloc(3);
      header.writeUIntLE(n * 8 + (repeat ? 2 : 0) + Number(last && at + n === end), 0, 3);
      parts.push(header, raw.subarray(at, at + (repeat ? 1 : n)));
      at += n;
    }
  }
  block(0, 8, false);
  block(8, PAGE - 2, true);
  block(PAGE - 2, PAGE + 2, false);
  block(PAGE + 2, raw.length, true, true);
  const compressed = Buffer.concat(parts);
  assert.ok(compressed.length < 1024);
  const resident = memoryStore(), disk = pagedFileStore(memoryFile(raw.length), 2);
  const threshold = PAGE + 1;
  let opens = 0;
  await assert.rejects(parseSave(reader(compressed), undefined, {
    store: resident, maxRawBytes: threshold + 1,
    spill: { threshold, maxRawBytes: raw.length, open: async () => {
      opens++; assert.equal(resident.size, threshold); return disk;
    } },
  }), /暂不支持/);
  assert.equal(opens, 1);
  assert.equal(resident.size, threshold);
  assert.equal(disk.size, raw.length);
  for (let p = 0; p < disk.pageCount; p++) {
    const expected = raw.subarray(p * PAGE, (p + 1) * PAGE);
    assert.deepEqual(Buffer.from(disk.page(p).subarray(0, expected.length)), expected);
  }
});

test('copy failure keeps the complete resident prefix and original guard', async () => {
  const raw = Buffer.alloc(3 * PAGE);
  raw.writeUInt32LE(0x2a2a6674);
  const resident = memoryStore(), disk = pagedFileStore({ write: () => 0, read: () => 0 });
  let discarded = 0;
  await assert.rejects(parseSave(reader(raw), undefined, {
    store: resident, maxRawBytes: PAGE * 2,
    spill: { threshold: PAGE, maxRawBytes: raw.length, open: async () => disk, discard: async () => { discarded++; } },
  }), /超过读取上限/);
  assert.equal(discarded, 1);
  assert.equal(resident.size, 2 * PAGE);
});

test('write failure after takeover is fatal and never resumes resident allocation', async () => {
  const raw = Buffer.alloc(3 * PAGE);
  raw.writeUInt32LE(0x2a2a6674);
  const resident = memoryStore(), disk = pagedFileStore({
    write: (bytes, { at }) => at < PAGE ? bytes.length : 0, read: () => 0,
  });
  await assert.rejects(parseSave(reader(raw), undefined, {
    store: resident, spill: { threshold: PAGE, maxRawBytes: raw.length, open: async () => disk },
  }), err => err instanceof StoreError && err.operation === 'write');
  assert.equal(resident.size, PAGE);
});

test('quota rejection during open falls back without changing the resident limit', async () => {
  const raw = Buffer.alloc(3 * PAGE);
  raw.writeUInt32LE(0x2a2a6674);
  const resident = memoryStore();
  await assert.rejects(parseSave(reader(raw), undefined, {
    store: resident, maxRawBytes: 2 * PAGE, spill: {
      threshold: PAGE, maxRawBytes: raw.length,
      open: async () => { throw new DOMException('quota', 'QuotaExceededError'); },
    },
  }), /超过读取上限/);
  assert.equal(resident.size, 2 * PAGE);
});

test('a changed replay prefix cannot produce a map bearing a different source hash', async () => {
  const raw = Buffer.alloc(PAGE * 2);
  raw.writeUInt32LE(0x2a2a6674);
  raw.writeUInt32LE(590, 4);
  await assert.rejects(parseSave(reader(raw), undefined, {
    spill: { threshold: PAGE, maxRawBytes: raw.length, open: async () => { raw[100]++; return undefined; } },
  }), /存档已改变/);
});

test('memory allocation errors during decompression are not mislabelled as corrupt saves', async () => {
  // Valid Zstandard frame containing one 64-byte raw block (block header: (64 << 3) | 1 = 0x000201).
  const zstd = Buffer.concat([Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0, 0x38, 0x01, 0x02, 0x00]), Buffer.alloc(64)]);
  const oom = new Error('out of memory');
  const store = memoryStore();
  store.append = () => { throw oom; };
  await assert.rejects(parseSave(reader(zstd), undefined, { store }), err => err === oom);
});
