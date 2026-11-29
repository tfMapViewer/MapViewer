import type { ShoreTile, TerrainBounds } from './types.ts';

// One 256 m save tile contains 64 x 64 cells. Only tiles crossed by the
// waterline are published. A bit per node preserves islands and the water
// gradient; each mixed cell stores four edge fractions (1/255 of 4 metres).
export const CELLS = 64;
export const SIDE = CELLS + 1;
const MASK_BYTES = Math.ceil(SIDE * SIDE / 8);
export const SHORE_TILE_HEADER = 4 + MASK_BYTES;
const RECORD = 6;
const SADDLE = 0x8000;

export function packShoreTile(
  tileId: number,
  heights: ArrayLike<number> & Iterable<number>,
  level: number,
): Uint8Array | null {
  let min = Infinity, max = -Infinity;
  for (const height of heights) {
    min = Math.min(min, height); max = Math.max(max, height);
  }
  if (min >= level || max < level) return null;
  const bytes = new Uint8Array(SHORE_TILE_HEADER + RECORD * CELLS * CELLS);
  const data = new DataView(bytes.buffer);
  data.setUint16(0, tileId, true);
  let end = SHORE_TILE_HEADER;
  // Save rows run south to north. Canvas nodes run north to south and
  // sit at tile corners, unlike the overview's raster pixel centres.
  for (let y = 0; y < SIDE; y++) {
    const row = (CELLS - y) * SIDE;
    for (let x = 0; x < SIDE; x++) {
      const i = row + x, node = y * SIDE + x, a = heights[i];
      if (a >= level) bytes[4 + (node >> 3)] |= 1 << (node & 7);
      if (x === CELLS || y === CELLS) continue;
      const b = heights[i + 1], c = heights[i - SIDE + 1], d = heights[i - SIDE];
      const mask = Number(a >= level) | (Number(b >= level) << 1) | (Number(c >= level) << 2) | (Number(d >= level) << 3);
      if (mask === 0 || mask === 15) continue;
      const centreLand = (mask === 5 || mask === 10) && (a + b + c + d) / 4 >= level;
      data.setUint16(end, y * CELLS + x + (centreLand ? SADDLE : 0), true);
      const corners = [a, b, c, d];
      for (let edge = 0; edge < 4; edge++) {
        const from = corners[edge], to = corners[(edge + 1) % 4];
        if ((from >= level) !== (to >= level)) bytes[end + 2 + edge] = Math.round(255 * (level - from) / (to - from));
      }
      end += RECORD;
    }
  }
  data.setUint16(2, (end - SHORE_TILE_HEADER) / RECORD, true);
  return bytes.slice(0, end);
}

export function nodeLand(mask: Uint8Array, node: number): number {
  return (mask[node >> 3] >> (node & 7)) & 1;
}

export function cellMask(mask: Uint8Array, x: number, y: number): number {
  const i = y * SIDE + x;
  return nodeLand(mask, i) | (nodeLand(mask, i + 1) << 1)
    | (nodeLand(mask, i + SIDE + 1) << 2) | (nodeLand(mask, i + SIDE) << 3);
}

export function shoreTileLimit({ w, h }: Pick<TerrainBounds, 'w' | 'h'>): number {
  const columns = w / 32, rows = h / 32;
  if (!Number.isInteger(columns) || !Number.isInteger(rows) || columns <= 0 || rows <= 0 || rows * columns > 65536) throw Error('无效的岸线尺寸');
  return columns * rows;
}

// In v4 the two bytes of each cell index are in separate columns, and
// form a delta from the previous index. The fraction bytes have no constraints.
export function checkShoreCells(mask: Uint8Array, cells: Uint8Array, count: number, packed = false): void {
  let previous = -1;
  for (let j = 0; j < count; j++) {
    const low = packed ? j : j * RECORD;
    const word = cells[low] | (cells[low + (packed ? count : 1)] << 8);
    const cell = (word & ~SADDLE) + (packed ? previous : 0);
    const bits = cellMask(mask, cell % CELLS, Math.floor(cell / CELLS));
    if (cell <= previous || cell >= 4096 || bits === 0 || bits === 15 || ((word & SADDLE) && bits !== 5 && bits !== 10)) throw Error('无效的岸线单元');
    previous = cell;
  }
}

export function indexShoreTiles(bytes: Uint8Array, terrain: Pick<TerrainBounds, 'w' | 'h'>): Map<number, ShoreTile> {
  const limit = shoreTileLimit(terrain);
  const tiles = new Map<number, ShoreTile>(), data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  while (at < bytes.length) {
    if (at + SHORE_TILE_HEADER > bytes.length) throw Error('岸线数据不完整');
    const id = data.getUint16(at, true), count = data.getUint16(at + 2, true);
    const start = at + SHORE_TILE_HEADER, end = start + count * RECORD;
    if (id >= limit || tiles.has(id) || !count || count > 4096 || end > bytes.length) throw Error('无效的岸线分块');
    const mask = bytes.subarray(at + 4, start);
    checkShoreCells(mask, bytes.subarray(start, end), count);
    tiles.set(id, { mask, cells: bytes.subarray(start, end) });
    at = end;
  }
  return tiles;
}
