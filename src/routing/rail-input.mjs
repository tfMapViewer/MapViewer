import { edgeKey } from '../shared/network-facts.ts';
import { RAIL_MODES } from '../shared/route-data.ts';
// Reader-side adapter. Rows preserve the directed adjacency order of the save.
export const railRowWidth = 16;
export function packRail(graph, point, terminalNodes) {
  const rows = [];
  for (const edges of graph.values()) for (const edge of edges) {
    if (!(edge.modes & RAIL_MODES)) continue;
    const sample = t => point(edge, edge.reverse ? 1-t : t);
    const start = sample(0), end = sample(1);
    const nearStart = sample(1e-5), nearEnd = sample(1-1e-5);
    const key = edgeKey(edge.entity, edge.index) * (edge.reverse ? -1 : 1);
    rows.push(key, edge.from, edge.to, edge.modes, edge.len, edge.speed,
      Number(terminalNodes.has(edge.from)), (edge.signalDirections || []).filter(d => d === edge.reverse).length,
      ...start, ...end, nearStart[0]-start[0], nearStart[1]-start[1], end[0]-nearEnd[0], end[1]-nearEnd[1]);
  }
  return Float64Array.from(rows);
}
