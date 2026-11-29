import { SHORE_TILE_HEADER } from './shore4.ts';

// The v4 envelope preserves the original JSON and section lengths. meta.format
// identifies the terrain layout: heights, optional shoreline, optional depths.
export const PAYLOAD_FORMAT = 4;
export class PayloadError extends Error {}


function corrupt(): never { throw new PayloadError('地图数据损坏'); }

// Difference from the plane through the three preceding neighbours. Typed
// arrays perform the same modular arithmetic when writing and restoring.
function prediction(samples: Uint8Array, i: number, x: number, width: number): number {
  const left = x ? samples[i - 1] : 0;
  if (i < width) return left;
  return left + samples[i - width] - (x ? samples[i - width - 1] : 0);
}

function shoreline(input: Uint8Array, output: Uint8Array, at: number, inverse: boolean): void {
  while (at < input.length) {
    if (at + SHORE_TILE_HEADER > input.length) corrupt();
    const count = input[at + 2] | input[at + 3] << 8;
    at += SHORE_TILE_HEADER;
    if (!count || count > 4096 || at + count * 6 > input.length) corrupt();
    let previous = -1;
    for (let j = 0; j < count; j++) {
      const record = at + 6 * j;
      if (inverse) {
        const delta = input[at + j] | input[at + count + j] << 8;
        previous += delta & 0x7fff;
        if (previous < 0 || previous >= 4096) corrupt();
        output[record] = previous;
        output[record + 1] = previous >> 8 | (delta >> 8 & 0x80);
      } else {
        const word = input[record] | input[record + 1] << 8;
        const cell = word & 0x7fff;
        if (cell <= previous || cell >= 4096) corrupt();
        const delta = (cell - previous) | (word & 0x8000);
        previous = cell;
        output[at + j] = delta;
        output[at + count + j] = delta >> 8;
      }
      for (let field = 2; field < 6; field++) {
        const column = at + field * count + j;
        if (inverse) output[record + field] = input[column];
        else output[column] = input[record + field];
      }
    }
    at += count * 6;
  }
}

interface EnvelopeMeta {
  format?: number;
  edgeCount?: number;
  terrain?: { w?: number; h?: number; shore4Bytes?: number };
}

export function readMapHeader(bytes: Uint8Array) {
  if (bytes.length < 12) corrupt();
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (header.getUint32(0, true) !== 0x4d334654) corrupt();
  return { version: header.getUint32(4, true), length: header.getUint32(8, true) };
}

export function mapLayout(meta: EnvelopeMeta, version: number, inverse: boolean) {
  const legacy = inverse && version >= 1 && version <= 3;
  if (inverse && !legacy && version !== PAYLOAD_FORMAT) throw new PayloadError('查看器暂不支持这张分享地图。');
  const layout = meta?.format, n = meta?.edgeCount, t = meta?.terrain;
  if (layout === undefined || ![1, 2, 3].includes(layout) || ((!inverse || legacy) && layout !== version)) corrupt();
  const shoreLength = layout >= 2 ? t?.shore4Bytes : 0;
  if (typeof n !== 'number' || typeof t?.w !== 'number' || typeof t?.h !== 'number' || typeof shoreLength !== 'number') corrupt();
  if (![n, t.w, t.h, shoreLength].every(v => Number.isSafeInteger(v) && v >= 0)) corrupt();
  return { layout, n, w: t.w, h: t.h, shoreLength, legacy };
}

function transform(input: Uint8Array, inverse: boolean): Uint8Array {
  const { version, length } = readMapHeader(input);
  if (length > input.length - 12) corrupt();
  let meta: EnvelopeMeta;
  try { meta = JSON.parse(new TextDecoder().decode(input.subarray(12, 12 + length))) as EnvelopeMeta; } catch { corrupt(); }
  const { layout, n, w, h, shoreLength, legacy } = mapLayout(meta, version, inverse);
  const start = 12 + 4 * Math.ceil(length / 4) + 4 * Math.ceil(n / 4) + 32 * n;
  const end = start + w * h, shore = input.length - shoreLength;
  if (end > shore || (layout < 3 && end !== shore) || (shore - end) % 2) corrupt();

  if (legacy) return input; // Already in the canonical section layout.

  const out = new Uint8Array(input);
  new DataView(out.buffer).setUint32(4, inverse ? layout : PAYLOAD_FORMAT, true);
  const original = input.subarray(start, end), filtered = out.subarray(start, end);
  const heights = inverse ? filtered : original;
  // Keep just the previous depth row. Land has zero depth in the predictor.
  const row = layout === 3 && heights.length ? new Uint16Array(w) : null;
  const waterCount = (shore - end) / 2;
  let j = 0, x = 0, left = 0, upperLeft = 0;
  for (let i = 0; i < heights.length; i++) {
    const pred = prediction(heights, i, x, w);
    filtered[i] = inverse ? original[i] + pred : original[i] - pred;
    const above = row ? row[x] : 0;
    let depth = 0;
    if (row && !heights[i]) {
      if (j >= waterCount) corrupt();
      const expected = above + (x ? left - upperLeft : 0);
      const word = end + 2 * j, low = end + j, high = low + waterCount;
      if (inverse) {
        depth = (expected + (input[low] | input[high] << 8)) & 0xffff;
        out[word] = depth;
        out[word + 1] = depth >> 8;
      } else {
        depth = input[word] | input[word + 1] << 8;
        const delta = depth - expected;
        out[low] = delta;
        out[high] = delta >> 8;
      }
      j++;
    }
    if (row) row[x] = depth;
    upperLeft = above;
    left = depth;
    if (++x === w) x = 0;
  }
  if (j !== waterCount) corrupt();
  shoreline(input, out, shore, inverse);
  return out;
}

export const packMapBytes = (bytes: Uint8Array): Uint8Array => transform(bytes, false);
export const unpackMapBytes = (bytes: Uint8Array): Uint8Array => transform(bytes, true);
