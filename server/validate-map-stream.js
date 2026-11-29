import { PayloadError, mapLayout, readMapHeader } from '../dist/node/shared/map-compression.js';
import { summarizeMapFields } from '../dist/node/shared/mapdata.js';
import { validateMapMetadata } from './validate-map-metadata.js';
import { SHORE_TILE_HEADER, checkShoreCells, shoreTileLimit } from '../dist/node/shared/shore4.js';

const corrupt = () => new PayloadError('地图数据损坏');
const badLength = () => new PayloadError('地图数据长度不符');
const badShore = () => new PayloadError('地图岸线数据损坏');
const align4 = length => 4 * Math.ceil(length / 4);

async function readMetadata(reader) {
  const { version, length } = readMapHeader(await reader.read(12, corrupt));
  const { header: meta, roadNodes, cities, facilities, lines } = await validateMapMetadata(reader, length);
  const layout = mapLayout(meta, version, true);
  const { n, w, h, shoreLength } = layout;
  const minLength = 12 + align4(length) + align4(n) + n * 32 + w * h + shoreLength;
  if (!Number.isSafeInteger(minLength)) throw corrupt();
  if (minLength > reader.limit) throw reader.tooLarge();

  await reader.consume(align4(length) - length, corrupt);
  let rail = 0, plainRoads = 0;
  await reader.consume(n, badLength, chunk => {
    for (const kind of chunk) {
      rail += kind & 1;
      plainRoads += Number(kind === 0);
    }
  });
  if (roadNodes !== undefined && roadNodes !== 2 * plainRoads) throw new PayloadError('道路节点数据损坏');
  const stats = summarizeMapFields(
    { version: meta.game, date: meta.date, sourceSha256: meta.sourceSha256, terrain: { w, h }, cities: { length: cities } },
    facilities, rail, n - rail, lines,
  );
  return { ...layout, stats };
}

async function waterCells(reader, size, width, packed) {
  // Only the height row is needed to count depth samples. Every 16-bit depth
  // delta is legal, so the depth planes can be consumed without unshuffling.
  const row = packed && size ? new Uint8Array(width) : null;
  let water = 0, x = 0, left = 0, upperLeft = 0;
  await reader.consume(size, badLength, chunk => {
    for (const sample of chunk) {
      if (!row) {
        water += Number(sample === 0);
        continue;
      }
      const above = row[x];
      const height = (sample + above + (x ? left - upperLeft : 0)) & 255;
      water += Number(height === 0);
      row[x] = left = height;
      upperLeft = above;
      if (++x === width) x = 0;
    }
  });
  return water;
}

async function checkShore(reader, layout) {
  let limit;
  try { limit = shoreTileLimit(layout); } catch { throw badShore(); }
  const seen = new Uint8Array(limit);
  let bytes = layout.shoreLength;
  while (bytes) {
    if (bytes < SHORE_TILE_HEADER) throw badShore();
    const header = await reader.read(SHORE_TILE_HEADER, badShore);
    const id = header[0] | (header[1] << 8), count = header[2] | (header[3] << 8);
    const size = SHORE_TILE_HEADER + count * 6;
    if (id >= limit || seen[id] || !count || count > 4096 || size > bytes) throw badShore();
    seen[id] = 1;
    const cells = await reader.read(count * (layout.legacy ? 6 : 2), badShore);
    try { checkShoreCells(header.subarray(4), cells, count, !layout.legacy); } catch { throw badShore(); }
    if (!layout.legacy) await reader.consume(count * 4, badShore);
    bytes -= size;
  }
}

export async function validateMapStream(reader) {
  const layout = await readMetadata(reader);
  const { n, w, h, legacy, stats } = layout;
  await reader.consume(align4(n) - n + n * 32, badLength);
  if (layout.layout === 3) {
    const count = await waterCells(reader, w * h, w, !legacy);
    await reader.consume(count * 2, () => new PayloadError('地图水深数据长度不符'));
  } else {
    await reader.consume(w * h, badLength);
  }
  if (layout.layout >= 2) await checkShore(reader, layout);
  if (!await reader.end()) throw badLength();
  return stats;
}
