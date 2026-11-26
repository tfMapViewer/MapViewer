import { industrialSurface } from '../shared/plot-surfaces.ts';
import type { PlotSurfaceId } from '../shared/types.ts';

export interface GroundOwner {
  group: string;
  industry?: string | null;
  field?: boolean;
  scoped?: boolean;
  directory: string;
}

export interface GroundClassification {
  field?: boolean;
  surface?: PlotSurfaceId;
}

// An absent result means the layer is not a displayed ground fill (e.g. a hole or a border).
export function classifyGround(owner: GroundOwner, material: string): GroundClassification | undefined {
  const { group, industry, field, scoped, directory } = owner;
  const terrain = material.startsWith('terrain/materials/');
  if (material.startsWith('infrastructure/')) return undefined;
  if (industry) {
    if (!material.startsWith('industries/') && !(scoped && (terrain || material.startsWith(directory)))) return undefined;
    const surface: PlotSurfaceId | undefined = material.endsWith('/soil.gtex')
      ? 'soil'
      : material.endsWith('/wheat.gtex')
        ? 'crop'
        : field
          ? industrialSurface(industry)
          : undefined;
    return { field, surface };
  }
  if (group === 'stations/air') {
    if (material === 'industries/shared/gtex/cut_grass_mix.gtex') return { field: true };
    if (material.startsWith('stations/air/')) return { field: false };
  }
  if (material === 'stations/shared/industry_floor_high_priority.gtex') return { surface: 'asphalt' };
  if (material === 'stations/shared/industry_floor.gtex') return { surface: group === 'stations/water' ? 'quay' : 'asphalt' };
  if (terrain && (scoped || group.startsWith('stations/') || group === 'warehouses')) {
    if (material.startsWith('terrain/materials/gravel')) return { surface: 'gravel' };
    if (material.startsWith('terrain/materials/asphalt')) return { surface: 'asphalt' };
    if (scoped) return { field: false };
  }
  if (group === 'warehouses' && material.startsWith('warehouses/')) return { surface: 'warehouse' };
  if (group.startsWith('depots/') && material.startsWith(group + '/')) {
    return { surface: group === 'depots/water' ? 'slipway' : 'depot' };
  }
  if (group === 'stations/rail' && material.endsWith('/underground_station.gtex')) return { surface: 'asphalt' };
  return undefined;
}

// Trace a single manifold boundary in triangle-index order. Tessellators can leave
// interior and unused vertices. Multiple loops may describe a hole; never fill across it.
export function groundPerimeter(
  vertices: number,
  count: number,
  indexAt: (offset: number) => number,
): number[] | undefined {
  if (vertices < 3 || vertices > 4096 || count < 3 || count > 6 * vertices || count % 3) return undefined;
  const edges = new Map<number, number>();
  for (let i = 0; i < count; i += 3) {
    const a = indexAt(i), b = indexAt(i + 1), c = indexAt(i + 2);
    if (Math.max(a, b, c) >= vertices || a === b || b === c || c === a) return undefined;
    for (const [u, v] of [[a, b], [b, c], [c, a]] as const) {
      const key = Math.min(u, v) * vertices + Math.max(u, v);
      const times = (edges.get(key) || 0) + 1;
      if (times > 2) return undefined;
      edges.set(key, times);
    }
  }
  const links = new Map<number, number[]>();
  for (const [key, times] of edges) {
    if (times === 2) continue;
    const a = Math.floor(key / vertices), b = key % vertices;
    let la = links.get(a);
    if (!la) { la = []; links.set(a, la); }
    let lb = links.get(b);
    if (!lb) { lb = []; links.set(b, lb); }
    la.push(b);
    lb.push(a);
  }
  if (!links.size || [...links.values()].some(neighbors => neighbors.length !== 2)) return undefined;
  const start = Math.min(...links.keys()), ring = [start];
  let prev = start, next = Math.min(...links.get(start)!);
  while (next !== start) {
    ring.push(next);
    const [a, b] = links.get(next)!;
    [prev, next] = [next, a === prev ? b : a];
  }
  if (ring.length === links.size) return ring;
  return undefined;
}
