import type { MapData, NetworkEdge } from '../shared/types.ts';
import type { RoutePlan } from './assets.ts';

export interface JunctionLine {
  path: Path2D;
  color: string;
  width: number;
  dash: number[];
}

export interface JunctionPatch {
  outer: Path2D;
  inner: Path2D;
  border: string;
  surface: string;
  lines: JunctionLine[];
}

export interface RoadJunctionsResult {
  curves: Map<NetworkEdge, NetworkEdge>;
  patches: Map<NetworkEdge, JunctionPatch[]>;
}

interface JunctionArm {
  edge: NetworkEdge;
  end: 0 | 1;
  plan: RoutePlan;
  x: number;
  y: number;
}

interface ArmMarking {
  side: number;
  xy: [number, number];
  color: string;
  width: number;
  dash: string | null;
}

// Cross-sections at a small setback on each saved curve form the mouths of a junction.
function section(edge: NetworkEdge, t: number): [number, number, number, number] {
  const s = 1 - t;
  const result: number[] = [];
  for (const axis of [1, 2] as const) {
    const a = edge[axis] as number, b = edge[axis + 2] as number;
    const u = edge[axis + 4] as number, v = edge[axis + 6] as number;
    result.push(
      a * s * s * (1 + 2 * t) + b * t * t * (3 - 2 * t) + u * t * s * s - v * t * t * s,
      6 * s * t * (b - a) + u * s * (1 - 3 * t) + v * t * (3 * t - 2),
    );
  }
  return result as [number, number, number, number]; // x, dx/dt, y, dy/dt
}

function outline(points: [number, number][]): Path2D {
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list: [number, number][]): [number, number][] => {
    const chain: [number, number][] = [];
    for (const p of list) {
      while (chain.length >= 2) {
        const a = chain[chain.length - 2], b = chain[chain.length - 1];
        if ((b[0] - a[0]) * (p[1] - a[1]) > (b[1] - a[1]) * (p[0] - a[0])) break;
        chain.pop();
      }
      chain.push(p);
    }
    chain.pop();
    return chain;
  };
  const ring = [...half(points), ...half(points.reverse())];
  const path = new Path2D();
  ring.forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
  path.closePath();
  return path;
}

export function roadJunctions(
  map: Pick<MapData, 'edges' | 'roadNodes'>,
  routes: Record<string, RoutePlan>,
): RoadJunctionsResult {
  const nodes = new Map<string | number, JunctionArm[]>();
  const ranges = new Map<NetworkEdge, [number, number]>();
  const patches = new Map<NetworkEdge, JunctionPatch[]>();
  const curves = new Map<NetworkEdge, NetworkEdge>();
  let idIndex = 0;
  for (const edge of map.edges) {
    if (edge[0] || edge[9]) continue;
    const ids = map.roadNodes, template = edge[10] || '', plan = routes[template];
    for (const end of [0, 1] as const) {
      const id = ids?.[idIndex++];
      if (!plan?.bands.length || plan.track || edge[11]?.includes('/tunnel/')) continue;
      const at = 1 + 2 * end, x = edge[at] as number, y = edge[at + 1] as number;
      // Older maps have exact shared XY endpoints or bridge node IDs, but no
      // general topology. Never snap merely nearby endpoints on these maps.
      const family = template.split('/').slice(0, -1).join('/');
      const key = id ?? (edge[12 + end] as number | undefined) ?? (family + ':' + x + ',' + y);
      let list = nodes.get(key);
      if (!list) { list = []; nodes.set(key, list); }
      list.push({ edge, end, plan, x, y });
    }
  }
  for (const ends of nodes.values()) {
    if (ends.length < 2) continue;
    if (ends.length === 2) {
      const [a, b] = ends;
      const i = 5 + 2 * a.end, j = 5 + 2 * b.end;
      const sign = a.end === b.end ? 1 : -1;
      const ax = a.edge[i] as number, ay = a.edge[i + 1] as number;
      const bx = b.edge[j] as number, by = b.edge[j + 1] as number;
      const dot = sign * (ax * bx + ay * by);
      if (a.plan === b.plan && Math.hypot(a.x - b.x, a.y - b.y) < .1 &&
          dot < -.9998 * Math.hypot(ax, ay) * Math.hypot(bx, by)) continue;
    }
    const widest = ends.reduce((best, arm) => (arm.plan.width > best.plan.width ? arm : best));
    const outer: [number, number][] = [], inner: [number, number][] = [];
    const markings: ArmMarking[][] = [];
    let surface = widest.plan.bands[0][2];
    for (const arm of ends) {
      const { edge, end, plan } = arm, w = plan.width;
      const i = 5 + 2 * end;
      const speed = Math.hypot(edge[i] as number, edge[i + 1] as number) || Math.hypot(edge[3] - edge[1], edge[4] - edge[2]);
      const setback = Math.min(.35, widest.plan.width * (ends.length === 2 ? .75 : .52) / (speed || 1));
      const t = end ? 1 - setback : setback;
      const [x, dx, y, dy] = section(edge, t), length = Math.hypot(dx, dy) || 1;
      const point = (offset: number): [number, number] => [x - dy / length * offset, y + dx / length * offset];
      const band = plan.bands.find(([start, width]) => start + width >= w / 2) || plan.bands[0];
      const carriageway = plan.bands.filter(b => b[2] === band[2]);
      const last = carriageway[carriageway.length - 1];
      outer.push(point(w / 2), point(-w / 2));
      inner.push(point(w / 2 - carriageway[0][0]), point(w / 2 - last[0] - last[1]));
      if (ends.length === 2) {
        // Compare lateral positions in one travel direction even when both saved
        // curves point into the junction. A dropped lane terminates at its mouth.
        const reverse = arm === ends[0] ? !end : !!end;
        markings.push(plan.lines.map(([pos, color, width, dash]): ArmMarking => ({
          side: reverse ? 1 - pos / w : pos / w, xy: point(w / 2 - pos), color, width, dash,
        })).sort((a, b) => a.side - b.side));
      }
      if (arm === widest) surface = band[2];
      let range = ranges.get(edge);
      if (!range) { range = [0, 1]; ranges.set(edge, range); }
      range[end] = t;
    }
    const lines: JunctionLine[] = [];
    if (markings.length === 2) {
      const [from, to] = markings;
      let first = 0;
      for (const a of from) {
        let best = -1, distance = .12;
        for (let j = first; j < to.length; j++) {
          const d = Math.abs(a.side - to[j].side);
          if (d < distance && a.dash === to[j].dash) { best = j; distance = d; }
        }
        if (best < 0) continue;
        const path = new Path2D();
        path.moveTo(...a.xy); path.lineTo(...to[best].xy);
        lines.push({ path, color: a.color, width: a.width, dash: a.dash ? a.dash.split(' ').map(Number) : [] });
        first = best + 1;
      }
    }
    const patch: JunctionPatch = { outer: outline(outer), inner: outline(inner), border: widest.plan.bands[0][2], surface, lines };
    const owner = (ends.find(a => a.edge[11]?.includes('/bridge/')) || widest).edge;
    let ownerPatches = patches.get(owner);
    if (!ownerPatches) { ownerPatches = []; patches.set(owner, ownerPatches); }
    ownerPatches.push(patch);
  }
  for (const [edge, [start, end]] of ranges) {
    const [x, dx, y, dy] = section(edge, start), [X, dX, Y, dY] = section(edge, end);
    const span = end - start;
    curves.set(edge, [0, x, y, X, Y, dx * span, dy * span, dX * span, dY * span]);
  }
  return { curves, patches };
}
