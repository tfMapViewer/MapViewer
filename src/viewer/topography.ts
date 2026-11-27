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
  cosine = 1,
  sine = 0,
): void {
  // Intersect each world grid line with both the map and the viewport.
  // Use the upper or left visible end to place the label in screen space.
  const step = gridSpacing(z);
  const cx = (cosine * (W / 2 - ox) + sine * (H / 2 - oy)) / z;
  const cy = (sine * (W / 2 - ox) - cosine * (H / 2 - oy)) / z;
  const rx = (Math.abs(cosine) * W + Math.abs(sine) * H) / (2 * z);
  const ry = (Math.abs(sine) * W + Math.abs(cosine) * H) / (2 * z);
  const left = Math.max(t.left, cx - rx), right = Math.min(t.left + t.w * 8, cx + rx);
  const bottom = Math.max(t.top - t.h * 8, cy - ry), top = Math.min(t.top, cy + ry);
  if (left >= right || bottom >= top) return;
  ctx.save();
  ctx.beginPath();
  ctx.font = '10px system-ui, sans-serif';
  ctx.fillStyle = '#405349';
  ctx.strokeStyle = 'rgba(249,247,226,.85)'; ctx.lineWidth = 2;
  function line(x: number, y: number, wx: number, wy: number, n: number) {
    const sx = ox + (cosine * x + sine * y) * z, sy = oy + (sine * x - cosine * y) * z;
    const dx = (cosine * wx + sine * wy) * z, dy = (sine * wx - cosine * wy) * z;
    let start = 0, end = 1;
    for (const [origin, delta, limit] of [[sx, dx, W], [sy, dy, H]]) {
      if (delta === 0) {
        if (origin < 0 || origin > limit) return;
      } else {
        const lo = -origin / delta, hi = (limit - origin) / delta;
        start = Math.max(start, Math.min(lo, hi));
        end = Math.min(end, Math.max(lo, hi));
      }
    }
    if (start >= end) return;
    ctx.moveTo(sx + start * dx, sy + start * dy);
    ctx.lineTo(sx + end * dx, sy + end * dy);
    if (labels) {
      const near = (Math.abs(dx) > Math.abs(dy) ? dx : dy) < 0 ? end : start;
      const lx = Math.min(W - 40, sx + near * dx + 3), ly = Math.min(H - 3, sy + near * dy + 12);
      const label = step >= 1000 ? (n / 1000) + ' km' : n + ' m';
      ctx.strokeText(label, lx, ly); ctx.fillText(label, lx, ly);
    }
  }
  for (let x = Math.ceil(left / step) * step; x < right; x += step) line(x, bottom, 0, top - bottom, x);
  for (let y = Math.ceil(bottom / step) * step; y < top; y += step) line(left, y, right - left, 0, y);
  const pen = mapLineScale(z);
  ctx.lineWidth = .65 * pen; ctx.strokeStyle = 'rgba(53,73,63,.30)';
  ctx.setLineDash([3 * pen, 5 * pen]); ctx.stroke();
  ctx.restore();
}
