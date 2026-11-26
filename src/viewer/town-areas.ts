// Derive built-up areas from the same house footprints used in the close view.
// An 8 m grid matches the land mask. A 56 m window joins houses across a street.
import { fadeBetween } from './terrain.ts';
import type { NetworkEdge, TerrainData } from '../shared/types.ts';

export interface HouseTile {
  bounds: [number, number, number, number];
  path: Path2D;
}

export interface TownAreaTile {
  canvas: HTMLCanvasElement;
  bounds: [number, number, number, number];
}

const CELL = 8, TILE = 64, RADIUS = 3;
const REACH = 19; // 152 metres
const SIDE = TILE + 2 * REACH, STRIDE = SIDE + 1;
const WINDOW = 2 * RADIUS + 1;

export function buildTownAreas(houseTiles: HouseTile[], terrain: TerrainData, edges: NetworkEdge[] = []): TownAreaTile[] {
  if (!houseTiles.length) return [];
  const { left, top, w, h, pixels } = terrain;
  const columns = Math.ceil(w / TILE), batches = new Map<number, Path2D[]>();
  for (const { bounds: [x0, y0, x1, y1], path } of houseTiles) {
    const west = Math.max(0, Math.floor(((x0 - left) / CELL - REACH) / TILE));
    const east = Math.min(columns - 1, Math.floor(((x1 - left) / CELL + REACH) / TILE));
    const north = Math.max(0, Math.floor(((top - y1) / CELL - REACH) / TILE));
    const south = Math.min(Math.ceil(h / TILE) - 1, Math.floor(((top - y0) / CELL + REACH) / TILE));
    for (let y = north; y <= south; y++) {
      for (let x = west; x <= east; x++) {
        const key = y * columns + x;
        let list = batches.get(key);
        if (!list) { list = []; batches.set(key, list); }
        list.push(path);
      }
    }
  }

  // Only ground-level town streets in tiles that already contain nearby houses.
  const streets = new Map<number, Path2D>();
  for (const [kind, x, y, X, Y, a, b, c, d, air, template, structure] of edges) {
    if (kind || air || structure || !template?.includes('/street/town/')) continue;
    const xs = [x, x + a / 3, X - c / 3, X], ys = [y, y + b / 3, Y - d / 3, Y];
    const span = CELL * TILE, shoulder = 32;
    const west = Math.max(0, Math.floor((Math.min(...xs) - left - shoulder) / span));
    const east = Math.min(columns - 1, Math.floor((Math.max(...xs) - left + shoulder) / span));
    const north = Math.max(0, Math.floor((top - Math.max(...ys) - shoulder) / span));
    const south = Math.min(Math.ceil(h / TILE) - 1, Math.floor((top - Math.min(...ys) + shoulder) / span));
    for (let j = north; j <= south; j++) {
      for (let i = west; i <= east; i++) {
        const key = j * columns + i;
        if (!batches.has(key)) continue;
        let path = streets.get(key);
        if (!path) { path = new Path2D(); streets.set(key, path); }
        path.moveTo(x, y); path.bezierCurveTo(xs[1], ys[1], xs[2], ys[2], X, Y);
      }
    }
  }

  const mask = document.createElement('canvas');
  mask.width = mask.height = SIDE;
  const ctx = mask.getContext('2d', { willReadFrequently: true })!;
  const sum = new Uint32Array(STRIDE * STRIDE);
  const areas: TownAreaTile[] = [];
  for (const [key, paths] of batches) {
    const col = key % columns * TILE, row = Math.floor(key / columns) * TILE;
    const x = left + col * CELL, y = top - row * CELL;
    ctx.resetTransform();
    ctx.clearRect(0, 0, SIDE, SIDE);
    ctx.setTransform(1 / CELL, 0, 0, -1 / CELL, REACH - x / CELL, REACH + y / CELL);
    ctx.strokeStyle = 'red'; ctx.lineWidth = 64; ctx.lineCap = 'round';
    const street = streets.get(key);
    if (street) ctx.stroke(street);
    ctx.fillStyle = 'white';
    for (const path of paths) ctx.fill(path);
    const rgba = ctx.getImageData(0, 0, SIDE, SIDE).data;

    // Summed-area table of footprint coverage, including houses in adjacent tiles.
    for (let j = 0; j < SIDE; j++) {
      let line = 0;
      for (let i = 0; i < SIDE; i++) {
        const k = 4 * (j * SIDE + i);
        line += rgba[k + 1] * rgba[k + 3] / 255;
        sum[(j + 1) * STRIDE + i + 1] = line + sum[j * STRIDE + i + 1];
      }
    }
    const width = Math.min(TILE, w - col), height = Math.min(TILE, h - row);
    const image = new ImageData(width, height);
    let filled = false;
    for (let j = 0; j < height; j++) {
      for (let i = 0; i < width; i++) {
        if (!pixels[(row + j) * w + col + i]) continue;
        const center = (j + REACH) * STRIDE + i + REACH;
        const a = center - RADIUS * (STRIDE + 1), b = a + WINDOW;
        const below = WINDOW * STRIDE;
        const coverage = (sum[b + below] - sum[a + below] - sum[b] + sum[a]) / (255 * WINDOW * WINDOW);
        let alpha = fadeBetween(coverage, .065, .14);
        if (alpha < 1) {
          const u = center - REACH * STRIDE, d = center + REACH * STRIDE;
          const nw = sum[center] - sum[u] - sum[center - REACH] + sum[u - REACH];
          const ne = sum[center + REACH] - sum[u + REACH] - sum[center] + sum[u];
          const sw = sum[d] - sum[center] - sum[d - REACH] + sum[center - REACH];
          const se = sum[d + REACH] - sum[center + REACH] - sum[d] + sum[center];
          const density = Math.min(nw, ne, sw, se) / (255 * REACH * REACH);
          alpha = Math.max(alpha, fadeBetween(density, .016, .055));
          const k = 4 * ((j + REACH) * SIDE + i + REACH);
          if (rgba[k] > rgba[k + 1]) {
            const r = 8, topIdx = center - r * STRIDE, bottomIdx = center + r * STRIDE;
            const nearby = sum[bottomIdx + r] - sum[topIdx + r] - sum[bottomIdx - r] + sum[topIdx - r];
            alpha = Math.max(alpha, rgba[k + 3] / 255 * fadeBetween(nearby / (255 * 4 * r * r), .025, .09));
          }
        }
        if (!alpha) continue;
        filled = true;
        const k = 4 * (j * width + i);
        image.data[k] = 146; image.data[k + 1] = 133; image.data[k + 2] = 118;
        image.data[k + 3] = 205 * alpha;
      }
    }
    if (!filled) continue;
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    canvas.getContext('2d')!.putImageData(image, 0, 0);
    areas.push({ canvas, bounds: [x, y - height * CELL, x + width * CELL, y] });
  }
  return areas;
}
