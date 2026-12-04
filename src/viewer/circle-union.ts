import type { StationCatchment } from '../shared/types.ts';

export interface CircleUnionArc {
  cx: number;
  cy: number;
  r: number;
  start: number;
  end: number;
  full?: boolean;
}

export type CircleUnionLoop = CircleUnionArc[];

const TWO_PI = Math.PI * 2;
const DIST_EPS = 1e-3;
const ANGLE_EPS = 1e-6;

function normAngle(a: number): number {
  const m = a % TWO_PI;
  return m < 0 ? m + TWO_PI : m;
}

function arcPoint(arc: CircleUnionArc, angle: number): [number, number] {
  return [arc.cx + arc.r * Math.cos(angle), arc.cy + arc.r * Math.sin(angle)];
}

/**
 * Computes the exact outer boundary loops of the geometric union of 2D circles.
 * Contained circles are pruned, internal overlapping arcs are discarded, and
 * remaining outer arcs are stitched into closed loops (preserving disjoint islands).
 */
export function computeCircleUnionLoops(circles: readonly StationCatchment[]): CircleUnionLoop[] {
  const valid = circles
    .filter(c => Number.isFinite(c[0]) && Number.isFinite(c[1]) && Number.isFinite(c[2]) && c[2] > DIST_EPS)
    .slice()
    .sort((a, b) => b[2] - a[2]);

  if (!valid.length) return [];

  // 1. Prune circles completely contained inside (or identical to) a larger/earlier circle.
  const kept: StationCatchment[] = [];
  for (const c of valid) {
    let contained = false;
    for (const o of kept) {
      const d = Math.hypot(c[0] - o[0], c[1] - o[1]);
      if (d + c[2] <= o[2] + DIST_EPS) {
        contained = true;
        break;
      }
    }
    if (!contained) kept.push(c);
  }

  // 2. Intersect remaining circles pairwise and keep only outer arcs.
  const loops: CircleUnionLoop[] = [];
  const openArcs: CircleUnionArc[] = [];

  for (let i = 0; i < kept.length; i++) {
    const [x1, y1, r1] = kept[i];
    const cuts: number[] = [];
    for (let j = 0; j < kept.length; j++) {
      if (i === j) continue;
      const [x2, y2, r2] = kept[j];
      const dx = x2 - x1;
      const dy = y2 - y1;
      const d = Math.hypot(dx, dy);
      if (d >= r1 + r2 - DIST_EPS || d <= Math.abs(r1 - r2) + DIST_EPS) continue;
      const base = Math.atan2(dy, dx);
      const cosDelta = Math.max(-1, Math.min(1, (d * d + r1 * r1 - r2 * r2) / (2 * d * r1)));
      const delta = Math.acos(cosDelta);
      cuts.push(normAngle(base - delta), normAngle(base + delta));
    }

    if (!cuts.length) {
      loops.push([{ cx: x1, cy: y1, r: r1, start: 0, end: TWO_PI, full: true }]);
      continue;
    }

    cuts.sort((a, b) => a - b);
    const uniq: number[] = [];
    for (const a of cuts) {
      if (!uniq.length || a - uniq[uniq.length - 1] > ANGLE_EPS) uniq.push(a);
    }
    if (uniq.length > 1 && TWO_PI - uniq[uniq.length - 1] + uniq[0] <= ANGLE_EPS) {
      uniq.pop();
    }
    if (!uniq.length) {
      loops.push([{ cx: x1, cy: y1, r: r1, start: 0, end: TWO_PI, full: true }]);
      continue;
    }

    for (let k = 0; k < uniq.length; k++) {
      const start = uniq[k];
      const end = k + 1 < uniq.length ? uniq[k + 1] : uniq[0] + TWO_PI;
      if (end - start <= ANGLE_EPS) continue;
      const mid = (start + end) * 0.5;
      const mx = x1 + r1 * Math.cos(mid);
      const my = y1 + r1 * Math.sin(mid);
      let insideOther = false;
      for (let j = 0; j < kept.length; j++) {
        if (i === j) continue;
        const [x2, y2, r2] = kept[j];
        const dx = mx - x2;
        const dy = my - y2;
        if (dx * dx + dy * dy < (r2 - DIST_EPS) * (r2 - DIST_EPS)) {
          insideOther = true;
          break;
        }
      }
      if (!insideOther) {
        openArcs.push({ cx: x1, cy: y1, r: r1, start, end });
      }
    }
  }

  // 3. Stitch outer arcs head-to-tail into closed loops.
  const used = new Uint8Array(openArcs.length);
  const starts = openArcs.map(a => arcPoint(a, a.start));
  const ends = openArcs.map(a => arcPoint(a, a.end));

  for (let i = 0; i < openArcs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const loop: CircleUnionLoop = [openArcs[i]];
    const [loopSx, loopSy] = starts[i];
    let curIdx = i;

    for (let step = 0; step < openArcs.length; step++) {
      const [ex, ey] = ends[curIdx];
      if (Math.hypot(ex - loopSx, ey - loopSy) <= 0.25) break;

      let best = -1;
      let bestDist = 0.75;
      for (let j = 0; j < openArcs.length; j++) {
        if (used[j]) continue;
        const d = Math.hypot(starts[j][0] - ex, starts[j][1] - ey);
        if (d < bestDist) {
          bestDist = d;
          best = j;
        }
      }
      if (best < 0) break;
      used[best] = 1;
      loop.push(openArcs[best]);
      curIdx = best;
    }
    loops.push(loop);
  }

  return loops;
}
