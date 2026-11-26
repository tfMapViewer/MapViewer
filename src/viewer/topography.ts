import type { TerrainData } from '../shared/types.ts';

// Heights are quantized in the save reader: 30 raw units per land byte,
// at 0.05 metres/unit. Use the bin midpoint for interpolation above water.
export const HEIGHT_STEP = 1.5;
const TILE = 48;

export interface ContourTile {
  minor: Path2D;
  major: Path2D;
}

export function contourInterval(pixels: Uint8Array): number {
  const counts = new Uint32Array(256);
  // Sample evenly across large maps. Small maps use every sample.
  const stride = Math.max(1, Math.floor(pixels.length / 100000));
  let land = 0;
  for (let i = 0; i < pixels.length; i += stride) {
    const h = pixels[i];
    if (h) { counts[h]++; land++; }
  }
  let cumulative = 0;
  for (let h = 1; h < counts.length; h++) {
    cumulative += counts[h];
    if (cumulative >= land * .9) {
      const relief = (h - .5) * HEIGHT_STEP;
      return relief < 50 ? 5 : relief < 150 ? 10 : 20;
    }
  }
  return 20;
}

// Edge numbers go clockwise from the top. In alternating cells, use the
// centre height to choose which diagonal regions connect.
const segments: (number[] | null)[] = [
  [], [3, 0], [0, 1], [3, 1], [1, 2], null, [0, 2], [3, 2],
  [2, 3], [0, 2], null, [1, 2], [1, 3], [0, 1], [3, 0], [],
];

function contourTile(t: TerrainData, x0: number, y0: number, step: number, interval: number): ContourTile {
  const minor = new Path2D(), major = new Path2D();
  const xmax = Math.min(t.w - 1, x0 + TILE * step), ymax = Math.min(t.h - 1, y0 + TILE * step);
  for (let y = y0; y < ymax; y += step) {
    const yn = Math.min(y + step, ymax);
    for (let x = x0; x < xmax; x += step) {
      const xn = Math.min(x + step, xmax);
      const a = t.pixels[y * t.w + x], b = t.pixels[y * t.w + xn];
      const c = t.pixels[yn * t.w + xn], d = t.pixels[yn * t.w + x];
      if (!a || !b || !c || !d) continue;
      const lo = (Math.min(a, b, c, d) - .5) * HEIGHT_STEP;
      const hi = (Math.max(a, b, c, d) - .5) * HEIGHT_STEP;
      for (let n = Math.floor(lo / interval) + 1; n * interval <= hi; n++) {
        const level = n * interval / HEIGHT_STEP + .5;
        const mask = Number(a >= level) | (Number(b >= level) << 1) | (Number(c >= level) << 2) | (Number(d >= level) << 3);
        const edges = segments[mask] ?? (((a + b + c + d) / 4 >= level) === (mask === 5) ? [0, 1, 2, 3] : [3, 0, 1, 2]);
        const path = n % 5 === 0 ? major : minor;
        for (let i = 0; i < edges.length; i++) {
          let px = x, py = y;
          switch (edges[i]) {
            case 0: px += (xn - x) * (level - a) / (b - a); break;
            case 1: px = xn; py += (yn - y) * (level - b) / (c - b); break;
            case 2: py = yn; px += (xn - x) * (level - d) / (c - d); break;
            case 3: py += (yn - y) * (level - a) / (d - a); break;
          }
          if (i % 2) path.lineTo(px + .5, py + .5);
          else path.moveTo(px + .5, py + .5);
        }
      }
    }
  }
  return { minor, major };
}

// Symbolic map lines thin continuously toward overview, approaching their
// nominal screen width close up. z is CSS pixels per world metre.
export function mapLineScale(z: number): number {
  return Math.sqrt(z / (z + .2));
}

export function displayedInterval(baseInterval: number, z: number): number {
  // The scale bar spans at most 90 CSS pixels. Double the height interval
  // at its 500 m mark and again at 2 km, retaining nested contour levels.
  const visibleMetres = 90 / z;
  if (visibleMetres >= 2000) return baseInterval * 4;
  if (visibleMetres >= 500) return baseInterval * 2;
  return baseInterval;
}

export function drawContours(
  ctx: CanvasRenderingContext2D,
  t: TerrainData,
  cache: Map<string, ContourTile>,
  baseInterval: number,
  z: number,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const scale = 8 * z;
  const step = Math.min(32, 2 ** Math.max(0, Math.floor(Math.log2(3 / scale))));
  const interval = displayedInterval(baseInterval, z);
  const size = TILE * step;
  ctx.save();
  ctx.lineCap = 'round';
  const visible: ContourTile[] = [];
  for (let ty = Math.floor(Math.max(0, y - 1) / size) * size; ty < y + h; ty += size) {
    for (let tx = Math.floor(Math.max(0, x - 1) / size) * size; tx < x + w; tx += size) {
      const key = [step, interval, tx, ty].join('/');
      const tile = cache.get(key) ?? contourTile(t, tx, ty, step, interval);
      cache.delete(key); cache.set(key, tile);
      visible.push(tile);
    }
  }
  ctx.strokeStyle = 'rgba(89,79,63,.35)';
  const pen = mapLineScale(z) / scale; // contour paths use 8 m raster coordinates
  ctx.lineWidth = .62 * pen;
  for (const tile of visible) ctx.stroke(tile.minor);
  ctx.strokeStyle = 'rgba(81,69,55,.48)';
  ctx.lineWidth = 1.02 * pen;
  for (const tile of visible) ctx.stroke(tile.major);
  ctx.restore();
  while (cache.size > Math.max(256, visible.length)) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
}

export function gridSpacing(z: number): number {
  const target = Math.max(1, 110 / z);
  const unit = 10 ** Math.floor(Math.log10(target));
  return ([1, 2, 5, 10].find(n => n * unit >= target) ?? 10) * unit;
}

// Anchor both axes to world zero. Labels stay at the viewport edges when panning.
export function drawGrid(
  ctx: CanvasRenderingContext2D,
  t: Pick<TerrainData, 'left' | 'top' | 'w' | 'h'>,
  z: number,
  ox: number,
  oy: number,
  W: number,
  H: number,
  labels = true,
): void {
  const left = Math.max(0, ox + t.left * z), right = Math.min(W, ox + (t.left + t.w * 8) * z);
  const top = Math.max(0, oy - t.top * z), bottom = Math.min(H, oy - (t.top - t.h * 8) * z);
  if (left >= right || top >= bottom) return;
  const step = gridSpacing(z);
  const label = (n: number) => (step >= 1000 ? (n / 1000) + ' km' : n + ' m');
  ctx.save();
  ctx.beginPath(); ctx.rect(left, top, right - left, bottom - top); ctx.clip();
  ctx.beginPath();
  ctx.font = '10px system-ui, sans-serif';
  ctx.fillStyle = '#405349';
  ctx.strokeStyle = 'rgba(249,247,226,.85)'; ctx.lineWidth = 2;
  for (let n = Math.ceil((left - ox) / (z * step)) * step; ox + n * z < right; n += step) {
    const x = ox + n * z;
    ctx.moveTo(x, top); ctx.lineTo(x, bottom);
    if (labels) { ctx.strokeText(label(n), x + 3, top + 12); ctx.fillText(label(n), x + 3, top + 12); }
  }
  for (let n = Math.floor((oy - top) / (z * step)) * step; oy - n * z < bottom; n -= step) {
    const y = oy - n * z;
    ctx.moveTo(left, y); ctx.lineTo(right, y);
    if (labels && y > top + 24) {
      ctx.strokeText(label(n), left + 4, y - 3); ctx.fillText(label(n), left + 4, y - 3);
    }
  }
  const pen = mapLineScale(z);
  ctx.lineWidth = .65 * pen; ctx.strokeStyle = 'rgba(53,73,63,.30)';
  ctx.setLineDash([3 * pen, 5 * pen]); ctx.stroke();
  ctx.restore();
}
