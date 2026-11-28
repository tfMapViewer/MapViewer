import {
  resolveLegSegments,
  stopPosition,
} from './route-presentation.ts';
import type { LineRenderVisibility, RouteSegmentKind } from './route-presentation.ts';
import type { RouteLine } from '../shared/types.ts';

export type LineOverlapMode = 'focus' | 'parallel';

export interface CorridorMember {
  line: RouteLine;
  kind: RouteSegmentKind;
  reversed: boolean;
}

export interface CorridorArc {
  id: number;
  xy: number[];
  bounds: [number, number, number, number];
  length: number;
  members: CorridorMember[];
}

export interface StationHub {
  id: number;
  name: string;
  x: number;
  y: number;
  lines: RouteLine[];
}

export interface RouteLayoutIndex {
  arcs: CorridorArc[];
  hubs: StationHub[];
  hubById: Map<number, StationHub>;
}

const KIND_RANK: Record<RouteSegmentKind, number> = {
  observed: 3,
  estimate: 2,
  history: 1,
};

export function vertexKey(x: number, y: number): string {
  return `${Math.round(x * 10)},${Math.round(y * 10)}`;
}

function polylineStats(xy: number[]): {
  bounds: [number, number, number, number];
  length: number;
} {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let length = 0;
  for (let i = 0; i < xy.length; i += 2) {
    const x = xy[i], y = xy[i + 1];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (i >= 2) length += Math.hypot(x - xy[i - 2], y - xy[i - 1]);
  }
  return { bounds: [minX, minY, maxX, maxY], length };
}

/**
 * Deduplicate & split route polylines into undirected topological corridor arcs.
 * Vertices where two lines diverge or merge become split points so shared trunks
 * aggregate cleanly into a single CorridorArc for parallel normal-offset bundling.
 */
export function buildRouteLayout(
  lines: RouteLine[],
  visibility: LineRenderVisibility = {},
): RouteLayoutIndex {
  const hubs = buildStationHubs(lines);
  const hubById = new Map(hubs.map(h => [h.id, h]));

  // Collect all rendered polylines and detect topological split vertices.
  interface RawPoly {
    line: RouteLine;
    kind: RouteSegmentKind;
    xy: number[];
    keys: string[];
  }
  const rawPolys: RawPoly[] = [];
  const splitVertices = new Set<string>();
  const neighbours = new Map<string, string>();

  for (const line of lines) {
    for (const leg of line.legs) {
      for (const seg of resolveLegSegments(leg, visibility)) {
        const xy = seg.xy;
        if (xy.length < 4) continue;
        // Drop consecutive identical quantized vertices so neighbour checks stay exact.
        const cleanXy: number[] = [];
        const keys: string[] = [];
        for (let i = 0; i < xy.length; i += 2) {
          const k = vertexKey(xy[i], xy[i + 1]);
          if (keys.length && keys[keys.length - 1] === k) continue;
          keys.push(k);
          cleanXy.push(xy[i], xy[i + 1]);
        }
        if (keys.length < 2) continue;
        splitVertices.add(keys[0]);
        splitVertices.add(keys[keys.length - 1]);
        for (let i = 1; i + 1 < keys.length; i++) {
          const a = keys[i - 1], b = keys[i + 1];
          const pair = a < b ? `${a};${b}` : `${b};${a}`;
          const prev = neighbours.get(keys[i]);
          if (prev === undefined) neighbours.set(keys[i], pair);
          else if (prev !== pair) splitVertices.add(keys[i]);
        }
        rawPolys.push({ line, kind: seg.kind, xy: cleanXy, keys });
      }
    }
  }

  interface ArcBucket {
    id: number;
    xy: number[];
    byLine: Map<number, CorridorMember>;
  }
  const buckets: ArcBucket[] = [];
  const arcIndex = new Map<string, { id: number; reversed: boolean }>();

  for (const poly of rawPolys) {
    const { keys, xy, line, kind } = poly;
    let start = 0;
    for (let i = 1; i < keys.length; i++) {
      if (!splitVertices.has(keys[i]) && i < keys.length - 1) continue;
      const chunk = keys.slice(start, i + 1);
      const fwdKey = chunk.join(';');
      let entry = arcIndex.get(fwdKey);
      if (!entry) {
        const id = buckets.length;
        const revKey = [...chunk].reverse().join(';');
        arcIndex.set(fwdKey, { id, reversed: false });
        if (revKey !== fwdKey) arcIndex.set(revKey, { id, reversed: true });
        buckets.push({
          id,
          xy: xy.slice(start * 2, (i + 1) * 2),
          byLine: new Map(),
        });
        entry = { id, reversed: false };
      }
      const bucket = buckets[entry.id];
      const existing = bucket.byLine.get(line.id);
      if (!existing || KIND_RANK[kind] > KIND_RANK[existing.kind]) {
        bucket.byLine.set(line.id, { line, kind, reversed: entry.reversed });
      }
      start = i;
    }
  }

  const arcs: CorridorArc[] = buckets.map(bucket => {
    const members = [...bucket.byLine.values()];
    const { bounds, length } = polylineStats(bucket.xy);
    return {
      id: bucket.id,
      xy: bucket.xy,
      bounds,
      length,
      members,
    };
  });

  return { arcs, hubs, hubById };
}

export function buildStationHubs(lines: RouteLine[]): StationHub[] {
  const byId = new Map<number, { id: number; name: string; sx: number; sy: number; count: number; lines: Map<number, RouteLine> }>();
  for (const line of lines) {
    for (const stop of line.stops) {
      const pos = stopPosition(stop);
      if (!pos) continue;
      let entry = byId.get(stop.id);
      if (!entry) {
        entry = { id: stop.id, name: stop.name || '未命名站点', sx: 0, sy: 0, count: 0, lines: new Map() };
        byId.set(stop.id, entry);
      }
      // Prefer station center when available, otherwise average platform coordinates.
      const cx = stop.x !== undefined && Number.isFinite(stop.x) ? stop.x : pos[0];
      const cy = stop.y !== undefined && Number.isFinite(stop.y) ? stop.y : pos[1];
      entry.sx += cx;
      entry.sy += cy;
      entry.count++;
      if (!entry.name && stop.name) entry.name = stop.name;
      entry.lines.set(line.id, line);
    }
  }
  return [...byId.values()].map(e => ({
    id: e.id,
    name: e.name || '未命名站点',
    x: e.sx / e.count,
    y: e.sy / e.count,
    lines: [...e.lines.values()],
  }));
}

export interface PolylineTaper {
  start?: boolean;
  end?: boolean;
  px?: number;
}

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/**
 * Project a world polyline to screen CSS pixels and apply a smooth normal offset
 * so overlapping lines fan out side-by-side at constant screen separation.
 * When `taper.start` or `taper.end` is set, smoothly eases the offset to 0 at that endpoint
 * over `taper.px` screen pixels so lines meet seamlessly at track switches without gaps.
 */
export function projectOffsetPolyline(
  xy: number[],
  ox: number,
  oy: number,
  z: number,
  offsetPx: number,
  [a, b]: readonly number[] = [1, 0],
  taper?: PolylineTaper,
): Float32Array {
  const n0 = xy.length >> 1;
  let out = new Float32Array(xy.length);
  for (let i = 0; i < n0; i++) {
    out[i * 2] = ox + (a * xy[i * 2] + b * xy[i * 2 + 1]) * z;
    out[i * 2 + 1] = oy + (b * xy[i * 2] - a * xy[i * 2 + 1]) * z;
  }
  if (!offsetPx || n0 < 2) return out;

  const taperStart = Boolean(taper?.start);
  const taperEnd = Boolean(taper?.end);
  const taperPx = taper?.px ?? 24;
  let cum: number[] | null = null;
  let totalLen = 0;
  let t0 = 0;
  let t1 = 0;

  if (taperStart || taperEnd) {
    const rawCum: number[] = [0];
    for (let i = 1; i < n0; i++) {
      rawCum.push(rawCum[i - 1] + Math.hypot(out[i * 2] - out[(i - 1) * 2], out[i * 2 + 1] - out[(i - 1) * 2 + 1]));
    }
    totalLen = rawCum[n0 - 1];
    if (totalLen > 1e-3) {
      t0 = taperStart ? Math.min(taperPx, taperEnd ? totalLen * 0.45 : totalLen * 0.85) : 0;
      t1 = taperEnd ? Math.min(taperPx, taperStart ? totalLen * 0.45 : totalLen * 0.85) : 0;
      const targets: number[] = [];
      if (t0 > 2) targets.push(t0);
      if (t1 > 2 && totalLen - t1 > t0 + 2) targets.push(totalLen - t1);

      if (targets.length) {
        const subX: number[] = [out[0]];
        const subY: number[] = [out[1]];
        const subC: number[] = [0];
        let ti = 0;
        for (let i = 1; i < n0; i++) {
          const s0 = rawCum[i - 1], s1 = rawCum[i], seg = s1 - s0;
          while (ti < targets.length && targets[ti] < s1 - 1.5) {
            const cut = targets[ti++];
            if (cut > s0 + 1.5 && seg > 1e-3) {
              const f = (cut - s0) / seg;
              subX.push(out[(i - 1) * 2] + (out[i * 2] - out[(i - 1) * 2]) * f);
              subY.push(out[(i - 1) * 2 + 1] + (out[i * 2 + 1] - out[(i - 1) * 2 + 1]) * f);
              subC.push(cut);
            }
          }
          subX.push(out[i * 2]);
          subY.push(out[i * 2 + 1]);
          subC.push(s1);
        }
        out = new Float32Array(subX.length * 2);
        for (let i = 0; i < subX.length; i++) {
          out[i * 2] = subX[i];
          out[i * 2 + 1] = subY[i];
        }
        cum = subC;
      } else {
        cum = rawCum;
      }
    }
  }

  const n = out.length >> 1;
  const shifted = new Float32Array(out.length);
  for (let i = 0; i < n; i++) {
    const x = out[i * 2], y = out[i * 2 + 1];
    let localOff = offsetPx;
    if (cum && totalLen > 1e-3) {
      const s = cum[i];
      const wStart = t0 > 0 ? smoothstep(s / t0) : 1;
      const wEnd = t1 > 0 ? smoothstep((totalLen - s) / t1) : 1;
      localOff = offsetPx * Math.min(wStart, wEnd);
    }
    if (Math.abs(localOff) < 1e-4) {
      shifted[i * 2] = x;
      shifted[i * 2 + 1] = y;
      continue;
    }
    let nx = 0, ny = 0;
    if (i === 0) {
      const dx = out[2] - x, dy = out[3] - y, d = Math.hypot(dx, dy) || 1;
      nx = -dy / d; ny = dx / d;
    } else if (i === n - 1) {
      const dx = x - out[(i - 1) * 2], dy = y - out[(i - 1) * 2 + 1], d = Math.hypot(dx, dy) || 1;
      nx = -dy / d; ny = dx / d;
    } else {
      const dx1 = x - out[(i - 1) * 2], dy1 = y - out[(i - 1) * 2 + 1], d1 = Math.hypot(dx1, dy1) || 1;
      const dx2 = out[(i + 1) * 2] - x, dy2 = out[(i + 1) * 2 + 1] - y, d2 = Math.hypot(dx2, dy2) || 1;
      const n1x = -dy1 / d1, n1y = dx1 / d1;
      const n2x = -dy2 / d2, n2y = dx2 / d2;
      let bx = n1x + n2x, by = n1y + n2y;
      const bl = Math.hypot(bx, by);
      if (bl < 0.25) {
        nx = n1x; ny = n1y;
      } else {
        bx /= bl; by /= bl;
        // Miter scale clamped to 1.6 to avoid spikes on tight hairpins/reversals.
        const dot = Math.max(0.62, bx * n1x + by * n1y);
        nx = bx / dot; ny = by / dot;
      }
    }
    shifted[i * 2] = x + nx * localOff;
    shifted[i * 2 + 1] = y + ny * localOff;
  }
  return shifted;
}

export function pointToPolylineDistance(px: number, py: number, pts: ArrayLike<number>): number {
  let best = Infinity;
  for (let i = 2; i < pts.length; i += 2) {
    const ax = pts[i - 2], ay = pts[i - 1];
    const dx = pts[i] - ax, dy = pts[i + 1] - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
    const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    if (d < best) best = d;
  }
  return best;
}

export interface FocusedStopCluster {
  stopId: number;
  sx: number;
  sy: number;
  indices: number[];
  visits: number[];
  isActive: boolean;
}

export const STOP_BADGE_MERGE_PX = 26;

/**
 * Group a focused line's stops dynamically by actual screen-space distance within each station.
 * - Different platforms of the same station merge into a single multi-visit capsule (e.g. `1·3`)
 *   when their screen separation is narrower than `mergePx`.
 * - As the user zooms in and the parallel tracks separate past `mergePx`, each platform
 *   automatically splits into its own stop badge anchored to its exact track coordinates.
 * - Visits sharing the exact same platform (0 m apart) naturally stay merged at every zoom.
 */
export function clusterFocusedStops(
  stops: RouteLine['stops'],
  ox: number,
  oy: number,
  z: number,
  activeStopIndex: number | null,
  viewport?: { width: number; height: number; margin?: number },
  mergePx = STOP_BADGE_MERGE_PX,
  [a, b]: readonly number[] = [1, 0],
): FocusedStopCluster[] {
  const clustersByStation = new Map<number, (FocusedStopCluster & { sumX: number; sumY: number })[]>();
  const all: (FocusedStopCluster & { sumX: number; sumY: number })[] = [];
  const margin = viewport?.margin ?? 40;

  for (let i = 0; i < stops.length; i++) {
    const stop = stops[i];
    const pos = stopPosition(stop);
    if (!pos) continue;
    const sx = ox + (a*pos[0] + b*pos[1]) * z;
    const sy = oy + (b*pos[0] - a*pos[1]) * z;
    if (
      viewport
      && (sx < -margin || sx > viewport.width + margin || sy < -margin || sy > viewport.height + margin)
    ) {
      continue;
    }

    let stationClusters = clustersByStation.get(stop.id);
    if (!stationClusters) {
      stationClusters = [];
      clustersByStation.set(stop.id, stationClusters);
    }

    let target: (FocusedStopCluster & { sumX: number; sumY: number }) | undefined;
    let bestDist = mergePx;
    for (const c of stationClusters) {
      const d = Math.hypot(sx - c.sx, sy - c.sy);
      if (d < bestDist) {
        bestDist = d;
        target = c;
      }
    }

    if (target) {
      target.indices.push(i);
      target.visits.push(i + 1);
      target.sumX += sx;
      target.sumY += sy;
      target.sx = target.sumX / target.visits.length;
      target.sy = target.sumY / target.visits.length;
      if (activeStopIndex === i) target.isActive = true;
    } else {
      const created = {
        stopId: stop.id,
        sx,
        sy,
        sumX: sx,
        sumY: sy,
        indices: [i],
        visits: [i + 1],
        isActive: activeStopIndex === i,
      };
      stationClusters.push(created);
      all.push(created);
    }
  }

  return all;
}

export interface LineArrowSample {
  sx: number;
  sy: number;
  dx: number;
  dy: number;
}

export const LINE_ARROW_MIN_ZOOM = 0.42;

/**
 * Sample directional chevron positions evenly along a focused line's visible legs in screen space.
 * Hidden when zoomed out (`z < LINE_ARROW_MIN_ZOOM`), and suppresses arrows where an opposing
 * segment of the same line runs within `opposeClearPx` on screen (preventing `⋈` collisions on
 * single-track sections or unseparated parallel tracks until zoomed in close enough).
 */
export function sampleLineArrows(
  line: RouteLine,
  ox: number,
  oy: number,
  z: number,
  viewport: { width: number; height: number },
  visibility: LineRenderVisibility = {},
  {
    basis = [1, 0] as readonly number[],
    spacingPx = 68,
    opposeClearPx = 8,
    dedupePx = 24,
    stopClearPx = 18,
    stops = [] as { sx: number; sy: number; hw: number; hh: number }[],
  } = {},
): LineArrowSample[] {
  if (z < LINE_ARROW_MIN_ZOOM) return [];
  const { width: W, height: H } = viewport;
  const pad = 24;

  interface ScreenSeg {
    ax: number;
    ay: number;
    bx: number;
    by: number;
    dx: number;
    dy: number;
    len: number;
  }

  const chains: ScreenSeg[][] = [];
  const visibleSegs: ScreenSeg[] = [];

  for (const leg of line.legs) {
    for (const seg of resolveLegSegments(leg, visibility)) {
      const xy = seg.xy;
      if (xy.length < 4) continue;
      let chain: ScreenSeg[] = [];
      for (let i = 2; i < xy.length; i += 2) {
        const ax = ox + (basis[0]*xy[i - 2] + basis[1]*xy[i - 1]) * z, ay = oy + (basis[1]*xy[i - 2] - basis[0]*xy[i - 1]) * z;
        const bx = ox + (basis[0]*xy[i] + basis[1]*xy[i + 1]) * z, by = oy + (basis[1]*xy[i] - basis[0]*xy[i + 1]) * z;
        const inView =
          Math.max(ax, bx) >= -pad && Math.min(ax, bx) <= W + pad
          && Math.max(ay, by) >= -pad && Math.min(ay, by) <= H + pad;
        if (!inView) {
          if (chain.length) { chains.push(chain); chain = []; }
          continue;
        }
        const vx = bx - ax, vy = by - ay;
        const len = Math.hypot(vx, vy);
        if (len < 1e-3) continue;
        const s: ScreenSeg = { ax, ay, bx, by, dx: vx / len, dy: vy / len, len };
        chain.push(s);
        visibleSegs.push(s);
      }
      if (chain.length) chains.push(chain);
    }
  }

  if (!visibleSegs.length) return [];

  const hasOpposingNearby = (px: number, py: number, dx: number, dy: number): boolean => {
    const r2 = opposeClearPx * opposeClearPx;
    for (const s of visibleSegs) {
      if (dx * s.dx + dy * s.dy >= -0.5) continue;
      if (px < Math.min(s.ax, s.bx) - opposeClearPx || px > Math.max(s.ax, s.bx) + opposeClearPx) continue;
      if (py < Math.min(s.ay, s.by) - opposeClearPx || py > Math.max(s.ay, s.by) + opposeClearPx) continue;
      const vx = s.bx - s.ax, vy = s.by - s.ay;
      const l2 = vx * vx + vy * vy;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - s.ax) * vx + (py - s.ay) * vy) / l2)) : 0;
      const ddx = px - (s.ax + t * vx), ddy = py - (s.ay + t * vy);
      if (ddx * ddx + ddy * ddy <= r2) return true;
    }
    return false;
  };

  const out: LineArrowSample[] = [];
  const dedupe2 = dedupePx * dedupePx;

  for (const chain of chains) {
    let rem = spacingPx * 0.5;
    for (const s of chain) {
      let pos = rem;
      while (pos <= s.len) {
        const sx = s.ax + s.dx * pos;
        const sy = s.ay + s.dy * pos;
        if (sx >= 8 && sx <= W - 8 && sy >= 8 && sy <= H - 8) {
          let blocked = false;
          for (const st of stops) {
            if (Math.abs(sx - st.sx) <= st.hw + stopClearPx && Math.abs(sy - st.sy) <= st.hh + stopClearPx) {
              blocked = true;
              break;
            }
          }
          if (!blocked) {
            for (const prev of out) {
              const ex = sx - prev.sx, ey = sy - prev.sy;
              if (ex * ex + ey * ey < dedupe2 && s.dx * prev.dx + s.dy * prev.dy > 0.5) {
                blocked = true;
                break;
              }
            }
          }
          if (!blocked && !hasOpposingNearby(sx, sy, s.dx, s.dy)) {
            out.push({ sx, sy, dx: s.dx, dy: s.dy });
          }
        }
        pos += spacingPx;
      }
      rem = pos - s.len;
    }
  }

  return out;
}

export const PARALLEL_SPLIT_ZOOM = 1.6;
export const PARALLEL_WIDE_ZOOM = 2.6;

/**
 * Zoom-adaptive parallel capacity for Option C:
 * - Overview & medium zoom (`z < 1.6`): return 1 so overlapping lines render on the track
 *   centerline using alternating color stripes (zero lateral spread).
 * - Close-up (`1.6 <= z < 2.6`): up to 3 lines sit tightly side-by-side inside the rail bed.
 * - Very close (`z >= 2.6`): up to 4 lines sit tightly side-by-side; denser trunks stay striped.
 */
export function maxParallelLinesForZoom(z: number): number {
  if (z >= PARALLEL_WIDE_ZOOM) return 4;
  if (z >= PARALLEL_SPLIT_ZOOM) return 3;
  return 1;
}

/**
 * Deduplicate line colours on a shared corridor (case-insensitive) up to `limit` distinct bands
 * so alternating stripes stay readable even on very busy hubs.
 */
export function uniqueStrokeColors(colors: readonly string[], limit = 4): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of colors) {
    const key = c.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(c);
    if (out.length >= limit) break;
  }
  return out;
}
