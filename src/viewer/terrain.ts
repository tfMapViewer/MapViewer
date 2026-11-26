import { HEIGHT_STEP } from './topography.ts';
import { CELLS, cellMask } from '../shared/shore4.ts';
import type { ShoreTile, TerrainData } from '../shared/types.ts';
import type { ClimateColors } from './types.ts';
export type { ClimateColors };

export interface ElevationScaleResult {
  stops: [number, string][];
  palette: Uint32Array;
}

export interface DepthScaleResult {
  stops: [number, string][];
  palette: Uint32Array;
  unmeasured: number;
}

export interface CoarseShoreTile {
  water: Path2D;
  land: Path2D;
  landColor?: CanvasPattern | string;
  seaColor?: CanvasPattern | string;
}

export interface FineShoreTile {
  mixed: Path2D;
  land: Path2D;
  water: Path2D;
  canvas: HTMLCanvasElement;
  left: number;
  top: number;
  w: number;
  h: number;
  landColor: CanvasPattern | string;
  seaColor: CanvasPattern | string;
  ready: number;
}

// Zero slope at both ends keeps the change gradual in either zoom direction.
export function fadeBetween(value: number, start: number, end: number): number {
  const t = Math.min(1, Math.max(0, (value - start) / (end - start)));
  return t * t * (3 - 2 * t);
}

const rgb = (hex: string): number[] => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));

// Keep the asset pack's climate hues and expand their chroma around the same luma.
function saturate(hex: string, amount: number): string {
  const channels = rgb(hex);
  const luma = .2126 * channels[0] + .7152 * channels[1] + .0722 * channels[2];
  return '#' + channels.map(channel => {
    const value = Math.round(luma + (channel - luma) * amount);
    return Math.max(0, Math.min(255, value)).toString(16).padStart(2, '0');
  }).join('');
}

export function terrainColors(colors: ClimateColors): ClimateColors {
  return {
    ...colors,
    land: saturate(colors.land, 2.2),
    waterShallow: saturate(colors.waterShallow, 2),
    waterDeep: saturate(colors.waterDeep, 2),
  };
}

function ramp(from: string, to: string, steps: number, exponent = 1): Uint32Array {
  const a = rgb(from), b = rgb(to);
  const bytes = new Uint8ClampedArray(steps * 4);
  for (let i = 0; i < steps; i++) {
    const weight = (i / (steps - 1)) ** exponent;
    for (let k = 0; k < 3; k++) bytes[i * 4 + k] = a[k] + (b[k] - a[k]) * weight;
    bytes[i * 4 + 3] = 255;
  }
  return new Uint32Array(bytes.buffer);
}

// Hypsometric tints: climate-specific lowlands, then muted sandstone foothills,
// grey-brown high ground and pale summits. Heights are relative to water.
export function elevationScale(colors: ClimateColors, interval: number): ElevationScaleResult {
  const summit = Math.min(380, 30 * interval);
  const stops: [number, string][] = [
    [0, colors.land],
    [3 * interval, '#c6c99f'],
    [7 * interval, '#dfccaa'],
    [15 * interval, '#c2ad9c'],
    [summit, colors.snow ?? '#f1e7d6'],
  ];
  const palette = new Uint32Array(255);
  let first = 0;
  for (let i = 1; i < stops.length; i++) {
    // Land byte 1 represents the first 1.5 m above water.
    const last = Math.round(stops[i][0] / HEIGHT_STEP - .5);
    // Ease into the first hill tint so a few metres of relief do not mottle flat land.
    palette.set(ramp(stops[i - 1][1], stops[i][1], last - first + 1, i === 1 ? 2 : 1), first);
    first = last;
  }
  palette.fill(palette[first], first + 1);
  return { stops, palette };
}

export function depthScale(colors: ClimateColors): DepthScaleResult {
  const stops: [number, string][] = [
    [0, colors.waterShallow],
    [5, colors.waterDeep],
    [20, '#307d9b'],
    [60, '#245e82'],
    [100, '#193f62'],
  ];
  const palette = new Uint32Array(stops[stops.length - 1][0] * 10 + 1); // one colour per decimetre
  for (let i = 1; i < stops.length; i++) {
    const [from, a] = stops[i - 1], [to, b] = stops[i];
    palette.set(ramp(a, b, (to - from) * 10 + 1), from * 10);
  }
  return { stops, palette, unmeasured: palette[50] }; // climate waterDeep at the 5 m stop
}

export function makeBase(
  t: TerrainData,
  colors: ClimateColors,
  land: Uint32Array,
  bathymetry: DepthScaleResult | null,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = t.w;
  canvas.height = t.h;
  const ctx = canvas.getContext('2d')!, image = ctx.createImageData(t.w, t.h);
  const out = new Uint32Array(image.data.buffer);
  const sea = ramp(colors.waterDeep, colors.waterDeep, 2)[0];
  for (let i = 0; i < out.length; i++) {
    const height = t.pixels[i];
    if (height) out[i] = land[height - 1];
    else out[i] = bathymetry && t.depthDm ? bathymetry.palette[Math.min(bathymetry.palette.length - 1, t.depthDm[i])] : sea;
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

// Marching squares between terrain sample centres. Only mixed cells need detail:
// the base image already provides the elevation colours.
const SHORE_TILE = 128;
const corners: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
const midpoints: [number, number][] = [[.5, 0], [1, .5], [.5, 1], [0, .5]];

function shorelineTile({ pixels, w, h }: TerrainData, tx: number, ty: number): CoarseShoreTile | null {
  const water = new Path2D(), land = new Path2D();
  const sample = (x: number, y: number) =>
    Number(pixels[Math.max(0, Math.min(h - 1, y)) * w + Math.max(0, Math.min(w - 1, x))] > 0);
  // Neighbouring cells use the same tangent at their shared edge. Curve controls
  // stay inside the cell and its classified corners remain on their original side.
  function control(x: number, y: number, edge: number): [number, number] {
    const [mx, my] = midpoints[edge];
    let dx = 1 - 2 * mx, dy = 1 - 2 * my;
    if (dy) {
      const row = y + my;
      const across = sample(x, row + 1) + sample(x + 1, row + 1) - sample(x, row - 1) - sample(x + 1, row - 1);
      dx = -.5 * dy * across * (sample(x + 1, row) - sample(x, row));
    } else {
      const col = x + mx;
      const across = sample(col + 1, y) + sample(col + 1, y + 1) - sample(col - 1, y) - sample(col - 1, y + 1);
      dy = -.5 * dx * across * (sample(col, y + 1) - sample(col, y));
    }
    return [x + .5 + mx + .25 * dx, y + .5 + my + .25 * dy];
  }
  let mixed = false;
  // Repeat the outer samples across their half-cell margin at the map boundary.
  for (let y = ty === 0 ? -1 : ty; y < Math.min(ty + SHORE_TILE, h); y++) {
    const top = Math.max(y, 0) * w, bottom = Math.min(y + 1, h - 1) * w;
    for (let x = tx === 0 ? -1 : tx; x < Math.min(tx + SHORE_TILE, w); x++) {
      const left = Math.max(x, 0), right = Math.min(x + 1, w - 1);
      const mask = Number(pixels[top + left] > 0) | (Number(pixels[top + right] > 0) << 1)
        | (Number(pixels[bottom + right] > 0) << 2) | (Number(pixels[bottom + left] > 0) << 3);
      if (mask === 0 || mask === 15) continue;
      mixed = true;
      const u = x + .5 - tx, v = y + .5 - ty;
      water.rect(u, v, 1, 1);
      // Trace each run of land corners separately, including diagonal islands.
      for (let start = 0; start < 4; start++) {
        const prev = (start + 3) % 4;
        if (!(mask & (1 << start)) || (mask & (1 << prev))) continue;
        const [ax, ay] = midpoints[prev];
        land.moveTo(u + ax, v + ay);
        let k = start;
        while (mask & (1 << k)) {
          land.lineTo(u + corners[k][0], v + corners[k][1]);
          k = (k + 1) % 4;
        }
        const end = (k + 3) % 4;
        const [bx, by] = midpoints[end];
        const [c1x, c1y] = control(x, y, end), [c2x, c2y] = control(x, y, prev);
        land.lineTo(u + bx, v + by);
        land.bezierCurveTo(c1x, c1y, c2x, c2y, u + ax, v + ay);
        land.closePath();
      }
    }
  }
  return mixed ? { water, land } : null;
}

// A surface-only copy of the 8 m colour grid for filling shoreline geometry.
// Extend adjacent samples across the mask so interpolation at a deep bank
// doesn't read zero depth from the land. Padding keeps neighbouring tiles aligned.
export function coastPixels(
  t: TerrainData,
  tx: number,
  ty: number,
  side: number,
  palette: Uint32Array,
  water: boolean,
  out: Uint32Array,
  fallback = palette[0],
): void {
  const values = water ? t.depthDm! : t.pixels;
  for (let y = 0, i = 0; y < side; y++) {
    const row = Math.max(0, Math.min(t.h - 1, ty + y - 2));
    for (let x = 0; x < side; x++, i++) {
      const col = Math.max(0, Math.min(t.w - 1, tx + x - 2));
      const index = row * t.w + col;
      let value = values[index];
      if ((t.pixels[index] === 0) !== water) {
        let sum = 0, count = 0;
        for (let j = Math.max(0, row - 1); j <= Math.min(t.h - 1, row + 1); j++) {
          for (let k = Math.max(0, col - 1); k <= Math.min(t.w - 1, col + 1); k++) {
            const n = j * t.w + k;
            if ((t.pixels[n] === 0) === water) { sum += values[n]; count++; }
          }
        }
        if (!count) { out[i] = fallback; continue; }
        value = Math.round(sum / count);
      }
      const bin = water ? value : Math.max(0, value - 1);
      out[i] = palette[Math.min(palette.length - 1, bin)];
    }
  }
}

function coastPattern(
  ctx: CanvasRenderingContext2D,
  t: TerrainData,
  tx: number,
  ty: number,
  size: number,
  palette: Uint32Array,
  water: boolean,
  scale: number,
  fallback?: number,
): CanvasPattern {
  const side = size + 4;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = side;
  const image = new ImageData(side, side);
  coastPixels(t, tx, ty, side, palette, water, new Uint32Array(image.data.buffer), fallback);
  canvas.getContext('2d')!.putImageData(image, 0, 0);
  const pattern = ctx.createPattern(canvas, 'no-repeat')!;
  pattern.setTransform(new DOMMatrix([scale, 0, 0, scale, -2 * scale, -2 * scale]));
  return pattern;
}

export function drawShoreline(
  ctx: CanvasRenderingContext2D,
  terrain: TerrainData,
  tiles: Map<number, CoarseShoreTile | null>,
  colors: ClimateColors,
  zoom: number,
  x: number,
  y: number,
  w: number,
  h: number,
  landRamp: Uint32Array,
  bathymetry: DepthScaleResult | null,
): void {
  const scale = 8 * zoom;
  if (scale <= 1) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, terrain.w, terrain.h);
  ctx.clip();
  ctx.globalAlpha = fadeBetween(scale, 1, 2);
  for (let ty = Math.max(0, Math.floor((y - .5) / SHORE_TILE)) * SHORE_TILE; ty < y + h; ty += SHORE_TILE) {
    for (let tx = Math.max(0, Math.floor((x - .5) / SHORE_TILE)) * SHORE_TILE; tx < x + w; tx += SHORE_TILE) {
      const key = ty * terrain.w + tx;
      let tile = tiles.get(key);
      if (tile === undefined) {
        tile = shorelineTile(terrain, tx, ty);
        if (tile) {
          tile.landColor = coastPattern(ctx, terrain, tx, ty, SHORE_TILE, landRamp, false, 1);
          tile.seaColor = bathymetry
            ? coastPattern(ctx, terrain, tx, ty, SHORE_TILE, bathymetry.palette, true, 1, bathymetry.unmeasured)
            : colors.waterDeep;
        }
      }
      tiles.delete(key);
      tiles.set(key, tile);
      if (!tile) continue;
      ctx.save(); ctx.translate(tx, ty);
      ctx.fillStyle = tile.seaColor!; ctx.fill(tile.water);
      ctx.fillStyle = tile.landColor!; ctx.fill(tile.land);
      ctx.restore();
    }
  }
  ctx.restore();
  const visible = (Math.ceil(w / SHORE_TILE) + 2) * (Math.ceil(h / SHORE_TILE) + 2);
  while (tiles.size > Math.max(128, visible)) {
    const first = tiles.keys().next().value;
    if (first !== undefined) tiles.delete(first);
  }
}

function fineCoastTile(
  t: TerrainData,
  tx: number,
  ty: number,
  { mask, cells }: ShoreTile,
  landRamp: Uint32Array,
  bathymetry: DepthScaleResult | null,
  colors: ClimateColors,
): FineShoreTile {
  const mixed = new Path2D(), land = new Path2D(), water = new Path2D();
  let left = CELLS, top = CELLS, right = 0, bottom = 0;
  function include(x: number, y: number): void {
    left = Math.min(left, x); top = Math.min(top, y);
    right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
  }
  // Correct solid 4 m cells wherever the filtered 8 m base could show the opposite surface.
  // Outside this narrow strip the overview already has the correct colours.
  for (let y = 0; y < CELLS; y++) {
    const row = ty * 32 + Math.floor((y - 1) / 2);
    const a = Math.max(0, row) * t.w, b = Math.min(t.h - 1, row + 1) * t.w;
    for (let x = 0; x < CELLS; x++) {
      const bits = cellMask(mask, x, y);
      if (bits !== 0 && bits !== 15) continue;
      const col = tx * 32 + Math.floor((x - 1) / 2);
      const l = Math.max(0, col), r = Math.min(t.w - 1, col + 1);
      const isLand = bits === 15;
      if ((t.pixels[a + l] > 0) === isLand && (t.pixels[a + r] > 0) === isLand &&
          (t.pixels[b + l] > 0) === isLand && (t.pixels[b + r] > 0) === isLand) continue;
      (isLand ? land : water).rect(x, y, 1, 1);
      include(x, y);
    }
  }
  for (let i = 0; i < cells.length; i += 6) {
    const word = cells[i] + 256 * cells[i + 1], cell = word & 4095;
    const x = cell % CELLS, y = Math.floor(cell / CELLS);
    include(x, y);
    const invert = Boolean(word & 0x8000);
    const bits = cellMask(mask, x, y) ^ (invert ? 15 : 0);
    const path = invert ? water : land;
    mixed.rect(x, y, 1, 1);
    if (invert) land.rect(x, y, 1, 1);
    function crossing(edge: number): [number, number] {
      const f = cells[i + 2 + edge] / 255;
      const a = corners[edge], b = corners[(edge + 1) % 4];
      return [x + a[0] + f * (b[0] - a[0]), y + a[1] + f * (b[1] - a[1])];
    }
    for (let k = 0; k < 4; k++) {
      const prev = (k + 3) % 4;
      if (!(bits & (1 << k)) || (bits & (1 << prev))) continue;
      const start = crossing(prev);
      path.moveTo(...start);
      let n = k;
      while (bits & (1 << n)) {
        path.lineTo(x + corners[n][0], y + corners[n][1]);
        n = (n + 1) % 4;
      }
      const end = crossing((n + 3) % 4);
      path.lineTo(...end); path.closePath();
    }
  }
  const w = right - left, h = bottom - top;
  const canvas = document.createElement('canvas');
  canvas.width = w * 2; canvas.height = h * 2; // cached coverage at 2 m resolution
  const ctx = canvas.getContext('2d')!;
  const tile: FineShoreTile = {
    mixed,
    land,
    water,
    canvas,
    left,
    top,
    w,
    h,
    landColor: coastPattern(ctx, t, tx * 32, ty * 32, 32, landRamp, false, 2),
    seaColor: bathymetry
      ? coastPattern(ctx, t, tx * 32, ty * 32, 32, bathymetry.palette, true, 2, bathymetry.unmeasured)
      : colors.waterDeep,
    ready: 0,
  };
  ctx.scale(2, 2); ctx.translate(-left, -top);
  fillCoast(ctx, tile);
  return tile;
}

function fillCoast(ctx: CanvasRenderingContext2D, tile: FineShoreTile): void {
  ctx.fillStyle = tile.seaColor; ctx.fill(tile.mixed);
  ctx.fillStyle = tile.landColor; ctx.fill(tile.land);
  ctx.fillStyle = tile.seaColor; ctx.fill(tile.water);
}

export function drawFineShore(
  ctx: CanvasRenderingContext2D,
  t: TerrainData,
  tiles: Map<number, ShoreTile>,
  cache: Map<number, FineShoreTile>,
  colors: ClimateColors,
  zoom: number,
  x: number,
  y: number,
  w: number,
  h: number,
  landRamp: Uint32Array,
  bathymetry: DepthScaleResult | null,
  finish = false,
): boolean {
  if (zoom <= .1 || !tiles.size) return false;
  // A first zoom can expose hundreds of tiles. Keep showing the overview
  // beneath them and refine across animation frames instead of blocking input.
  const now = performance.now(), deadline = now + 4;
  let pending = false, built = false;
  const columns = t.w / 32;
  ctx.save();
  ctx.scale(.5, .5); // 4 m grid in the overview's 8 m coordinate system
  const detailOpacity = fadeBetween(zoom, .1, .22);
  const vectorOpacity = fadeBetween(zoom, .65, 1);
  const left = Math.floor(x / 32), right = Math.ceil((x + w) / 32);
  const top = Math.floor(y / 32), bottom = Math.ceil((y + h) / 32);
  for (let ty = top; ty < bottom; ty++) {
    for (let tx = left; tx < right; tx++) {
      const id = ty * columns + tx;
      const data = tiles.get(id);
      if (!data) continue;
      let tile = cache.get(id);
      if (!tile) {
        if (!finish && built && performance.now() >= deadline) { pending = true; continue; }
        built = true;
        tile = fineCoastTile(t, tx, ty, data, landRamp, bathymetry, colors);
        tile.ready = now;
      }
      cache.delete(id);
      cache.set(id, tile);
      const arrival = finish ? 1 : fadeBetween(now - tile.ready, 0, 140);
      if (arrival < 1) pending = true;
      const opacity = detailOpacity * arrival;
      const u = tx * CELLS, v = ty * CELLS;
      ctx.globalAlpha = opacity;
      if (vectorOpacity < 1) ctx.drawImage(tile.canvas, u + tile.left, v + tile.top, tile.w, tile.h);
      if (vectorOpacity === 0) continue;
      ctx.save();
      ctx.translate(u, v);
      ctx.globalAlpha = opacity * vectorOpacity;
      fillCoast(ctx, tile);
      ctx.restore();
    }
  }
  const limit = Math.max(384, (right - left + 2) * (bottom - top + 2));
  while (cache.size > limit) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
  ctx.restore();
  return pending;
}
