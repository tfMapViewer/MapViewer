import { PayloadError } from '../shared/map-compression.ts';
import { edgeKey, readLanes, shapePoint } from '../shared/network-facts.ts';
import {
  AIR_MODES,
  FREE_MODES,
  HELI_MODES,
  LAND_MODES as landTransportModes,
  RAIL_MODES,
  ROAD_MODES,
  STREET_MODES,
  TRAM_MODES as tramModes,
  WATER_MODES,
} from '../shared/route-data.ts';
import { packRail } from './rail-input.mjs';
import { packStreet } from './street-input.mjs';
import { packWater } from './free-input.mjs';
import { openRoutingMap } from './browser.mjs';
import { resolveLandPath } from './land-path.mjs';
import { freeTerminals, isFreeTransport } from './free-terminals.mjs';
import { otherLegRadius, otherLegDeparture } from './measure-flight.mjs';
import { buildRouteDocument } from './document.ts';
let compiledSolver;
function compileSolver() {
  return (compiledSolver ??= (async () => {
    const url = new URL('./tf3_routing.wasm', import.meta.url);
    if (url.protocol === 'file:' && typeof process !== 'undefined' && process.versions?.node) {
      const fsModule = 'node:fs/promises';
      const { readFile } = await import(/* @vite-ignore */ fsModule);
      return WebAssembly.compile(await readFile(url));
    }
    const response = await fetch(url);
    if (!response.ok) throw new Error('Routing module unavailable');
    return WebAssembly.compileStreaming(response);
  })().catch((err) => {
    compiledSolver = undefined;
    throw err;
  }));
}

export async function prepareRouting(map) {
  const facts = map.routingFacts;
  if (!facts || facts.v !== 1) throw new Error('此地图没有可计算的路网');
  const point = (e, t) => shapePoint(e.kind, e.shape, t);
  const graph = new Map(),
    networks = new Map(),
    lookup = new Map();
  const groups = new Map(facts.groups),
    terminals = new Map(facts.terminals);
  const terminalNodes = new Set([...terminals.values()].flat());
  const positions = new Map(facts.positions.map(([node, x, y]) => [node, [x, y]]));
  const streetOwners = new Set(facts.streets);
  const edgeAt = (entity, index) => lookup.get(edgeKey(entity, index));
  for (const e of readLanes(facts.lanes)) {
    const key = edgeKey(e.entity, e.index);
    if (lookup.has(key)) throw new PayloadError('地图路网数据损坏');
    e.speed = Math.min(e.limit, e.curve);
    e.reverse = false;
    let net = networks.get(e.entity);
    if (!net) {
      networks.set(e.entity, (net = []));
      net.opposite = [];
    }
    net.push(e);
    if (e.opposite >= 0) net.opposite[e.index] = e.opposite;
    lookup.set(key, e);
  }
  for (const [, , , steps] of facts.journeys) {
    for (const s of steps) {
      if (typeof s === 'number' && !lookup.has(Math.abs(s))) throw new PayloadError('地图路网数据损坏');
    }
  }
  for (const [key, dir, kind] of facts.signals) {
    const e = lookup.get(key);
    if (!e) continue;
    if (kind === 0) (e.signalDirections ??= []).push(!!dir);
    if (kind === 1) e[dir ? 'blockReverse' : 'blockForward'] = true;
  }
  let landModes = 0;
  function add(e) {
    if (!graph.has(e.from)) graph.set(e.from, []);
    graph.get(e.from).push(e);
  }
  for (const net of networks.values())
    for (const e of net) {
      if (!(e.modes & landTransportModes) || !Number.isFinite(e.len / e.speed) || e.len / e.speed < 0)
        continue;
      landModes |= e.modes;
      if (!e.blockForward) add(e);
      if (!e.forwardOnly && !e.blockReverse) add({ ...e, from: e.to, to: e.from, reverse: true });
    }
  const strips = facts.strips.map(([owner, role, node, keys]) => ({
    owner,
    role,
    node,
    edges: keys.map((k) => {
      const e = lookup.get(k);
      if (!e) throw new PayloadError('地图路网数据损坏');
      return e;
    }),
  }));
  const access = freeTerminals({ groups, terminals, networks, point, strips });
  const warnings = [];
  let solver;
  try {
    solver = await openRoutingMap(await compileSolver(), {
      railRows: landModes & RAIL_MODES ? packRail(graph, point, terminalNodes) : undefined,
      streetRows:
        landModes & STREET_MODES ? packStreet(graph, networks, terminalNodes, streetOwners) : undefined,
      water: map.terrain.depthDm ? packWater(map.terrain) : undefined,
    });
  } catch {
    warnings.push('寻路模块不可用，仅显示停靠站和已保存的车辆轨迹');
  }
  function polyline(path) {
    const points = [];
    for (const edge of path) {
      const steps = edge.kind ? Math.min(256, Math.max(1, Math.ceil(edge.len / 16))) : 1;
      for (let j = 0; j <= steps; j++) {
        const xy = point(edge, edge.reverse ? 1 - j / steps : j / steps);
        if (!xy.every(Number.isFinite)) return null;
        if (
          points.length &&
          !j &&
          !edge.laneGap &&
          Math.hypot(xy[0] - points.at(-2), xy[1] - points.at(-1)) > 2
        )
          return null;
        if (!points.length || j || edge.laneGap) points.push(...xy.map((v) => Math.round(10 * v) / 10 || 0));
      }
    }
    return points;
  }
  function directedKeys(edges) {
    return edges.map((e) =>
      e.entity === undefined ? null : edgeKey(e.entity, e.index) * (e.reverse ? -1 : 1)
    );
  }
  function recordedRoadEdges(edges, modes) {
    if (!(modes & ROAD_MODES)) return edges;
    return edges.map((b, i) => {
      const a = edges[i - 1];
      if (
        !a ||
        a.to === undefined ||
        b.from === undefined ||
        a.to === b.from ||
        Math.floor(a.to / 65536) !== Math.floor(b.from / 65536)
      )
        return b;
      const u = point(a, a.reverse ? 0 : 1),
        v = point(b, b.reverse ? 1 : 0);
      return Math.hypot(u[0] - v[0], u[1] - v[1]) <= 7 ? { ...b, laneGap: true } : b;
    });
  }
  function findPath(start, end, modes, via = [], multiple) {
    if (
      start === undefined ||
      end === undefined ||
      via.some((w) => !Number.isInteger(w.entity) || !Number.isInteger(w.edge))
    )
      return null;
    const mode = modes & RAIL_MODES || modes & STREET_MODES;
    const network = mode & RAIL_MODES ? solver?.rail : solver?.street;
    if (!network) return null;
    const keys = network.find(
      start,
      end,
      mode,
      via.map((w) => edgeKey(w.entity, w.edge)),
      multiple
    );
    return resolveLandPath(keys, edgeAt);
  }

  function stopNode(s) {
    return s && terminals.get(groups.get(s.id)?.[s.station])?.[s.terminal];
  }
  let knownNodes;
  function query({ from, to, modes, via = [], multiple = true }) {
    if (
      !Number.isInteger(modes) ||
      modes <= 0 ||
      modes > 65535 ||
      modes & ~(landTransportModes | FREE_MODES) ||
      [RAIL_MODES, ROAD_MODES, tramModes, AIR_MODES, HELI_MODES, WATER_MODES].filter((mask) => mask & modes).length !== 1 ||
      !Array.isArray(via) ||
      via.some((w) => !w || typeof w !== 'object')
    )
      return { status: 'missing' };
    if (!knownNodes) {
      knownNodes = new Set();
      for (const e of lookup.values()) {
        knownNodes.add(e.from);
        knownNodes.add(e.to);
      }
    }
    const start = typeof from === 'number' ? from : stopNode(from),
      end = typeof to === 'number' ? to : stopNode(to);
    if (!solver || !knownNodes.has(start) || !knownNodes.has(end)) return { status: 'missing' };
    if (modes & landTransportModes) {
      if (
        via.some(
          (w) =>
            !Number.isInteger(w.entity) ||
            !Number.isInteger(w.edge) ||
            w.entity < 0 ||
            w.entity > 0xffffffff ||
            w.edge < 0 ||
            w.edge > 65535 ||
            !edgeAt(w.entity, w.edge)
        )
      )
        return { status: 'missing' };
      const path = findPath(start, end, modes, via, multiple);
      if (!path) return { status: 'unreachable' };
      const xy = polyline(path);
      return xy ? { status: 'ok', keys: directedKeys(path), xy } : { status: 'missing' };
    }
    if (typeof from === 'number' || typeof to === 'number' || !isFreeTransport(modes))
      return { status: 'missing' };
    const depart = access({ ...from, platform: positions.get(start) }, modes, false),
      arrive = access({ ...to, platform: positions.get(end) }, modes, true);
    const anchors = via.map((w) => {
      if (w.entity === undefined) return w;
      const edge = edgeAt(w.entity, w.edge);
      if (!edge || !(edge.modes & modes) || !(w.param >= 0 && w.param <= 1)) return {};
      const [x, y] = point(edge, w.param);
      return { x, y };
    });
    if (anchors.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return { status: 'missing' };
    if (modes & WATER_MODES && !map.terrain.depthDm) return { status: 'missing' };
    let result;
    if (depart.length && arrive.length) result = solver.free.find(modes, depart, arrive, anchors);
    else if (modes & WATER_MODES && positions.has(start) && positions.has(end))
      result = solver.free.waterPath([
        positions.get(start),
        ...anchors.map((w) => [w.x, w.y]),
        positions.get(end),
      ]);
    else return { status: 'missing' };
    return result ? { status: 'ok', ...result } : { status: 'unreachable' };
  }
  function existingLines() {
    const lines = facts.lines.map((l) => ({ ...l, stops: l.stops.map((s) => ({ ...s })) }));
    const byId = new Map(lines.map((l) => [l.id, l]));
    const saved = facts.journeys.map(([id, dest, freeSpace, steps]) => ({
      line: byId.get(id),
      dest,
      freeSpace,
      edges: steps.map((s) => {
        if (Array.isArray(s)) return { kind: s[0], len: s[1], reverse: !!s[2], shape: s.slice(3) };
        const e = lookup.get(Math.abs(s));
        return s < 0 ? { ...e, from: e.to, to: e.from, reverse: true } : e;
      }),
    }));
    for (const line of lines) {
      if (line.stops.length < 2) continue;
      const nodes = line.stops.map((stop) => {
        const member = groups.get(stop.id)?.[stop.station];
        return terminals.get(member)?.[stop.terminal];
      });
      const terminalChoices = line.stops.map((stop, i) => {
        const choices = new Set();
        if (nodes[i] !== undefined) choices.add(nodes[i]);
        for (const [station, terminal] of stop.alternatives || []) {
          const id = groups.get(stop.id)?.[station];
          const key = terminals.get(id)?.[terminal];
          if (key !== undefined) choices.add(key);
        }
        return choices;
      });
      // Observation matching and route estimates use the same directed query.
      // Keep answers for this line alone, including unreachable sections.
      const paths = new Map();
      function pathFor(i, modes) {
        const key = modes + '/' + i;
        if (!paths.has(key))
          paths.set(
            key,
            findPath(
              nodes[i],
              nodes[(i + 1) % nodes.length],
              modes,
              line.stops[i].waypoints,
              nodes.length > 1
            )
          );
        return paths.get(key);
      }
      const records = saved.filter((v) => v.line === line);
      function evaluate(start, i, journeys, modes = line.modes) {
        const dest = (i + 1) % nodes.length,
          end = nodes[dest];
        let best,
          remaining = Infinity;
        for (const journey of journeys) {
          if (journey.dest !== dest) continue;
          const { edges } = journey;
          const last = edges.findLastIndex((e) => terminalChoices[dest].has(e.to));
          const first = edges.findIndex((e) => terminalChoices[i].has(e.from));
          if (first >= 0 && last >= first) {
            const section = recordedRoadEdges(edges.slice(first, last + 1), line.modes);
            const points = polyline(section);
            if (points)
              return {
                source: 'vehicle',
                points,
                keys: directedKeys(section),
                inferredJoins: section.flatMap((e, j) => (e.laneGap ? [j] : [])),
              };
          }
          if (!journey.freeSpace || !edges.some((e) => e.from === undefined)) continue;
          // In flight or on open water only the remaining journey may be saved.
          // Keep the path whose actual start is closest to the departure station.
          const lo = first >= 0 ? first : 0,
            hi = last >= lo ? last + 1 : edges.length;
          const points =
            polyline(edges.slice(lo, hi)) || polyline(edges.filter((edge) => edge.from === undefined));
          if (!points) continue;
          const a = line.stops[i],
            b = line.stops[dest];
          const gap = Math.hypot(points[0] - a.x, points[1] - a.y);
          if (Math.hypot(points.at(-2) - b.x, points.at(-1) - b.y) <= 1500 && gap < remaining) {
            remaining = gap;
            best = { source: 'vehicle-section', points };
          }
        }
        if (best) return best;
        if (!(modes & landTransportModes) || start === undefined || end === undefined) return null;
        const path = pathFor(i, modes);
        if (!path?.length) return null;
        // A vehicle may already be between stops. Only the contiguous, directed
        // tail ending at this exact terminal is backed by its movement record.
        let matched = 0;
        for (const journey of journeys) {
          if (journey.dest !== dest || journey.freeSpace) continue;
          const last = journey.edges.findLastIndex((edge) => edge.to === end);
          let k = 0;
          while (k <= last && k < path.length) {
            const actual = journey.edges[last - k],
              routed = path[path.length - 1 - k];
            if (
              actual.entity !== routed.entity ||
              actual.index !== routed.index ||
              actual.reverse !== routed.reverse
            )
              break;
            k++;
          }
          matched = Math.max(matched, k);
        }
        if (!matched) return null;
        const points = polyline(path);
        if (!points) return null;
        if (matched === path.length) return { source: 'vehicle', points };
        const tail = polyline(path.slice(-matched));
        if (!tail) return null;
        const confirmedFrom = points.length - tail.length;
        points[confirmedFrom] = tail[0];
        points[confirmedFrom + 1] = tail[1];
        return { source: 'network', points, confirmedFrom };
      }

      line.observed = nodes.map((n, i) => evaluate(n, i, records));
      if (isFreeTransport(line.modes)) {
        line.freeAccess = line.stops.map((s) => ({
          depart: access(s, line.modes, false),
          arrive: access(s, line.modes, true),
        }));
        line.freeVia = line.stops.map((s) =>
          (s.waypoints || []).map((w) => {
            if (w.entity === undefined) return w;
            const e = edgeAt(w.entity, w.edge);
            if (!e || !(e.modes & line.modes) || !(w.param >= 0 && w.param <= 1)) return w;
            const [x, y] = point(e, w.param);
            return { x, y };
          })
        );
        if (line.modes & AIR_MODES)
          line.turnRadii = nodes.map((_, i) =>
            otherLegRadius(records, (i + 1) % nodes.length, (e) => e.shape[2])
          );
        if (line.modes & HELI_MODES)
          line.departureLengths = nodes.map((_, i) =>
            otherLegDeparture(records, (i + 1) % nodes.length, point)
          );
      }
      function calculate(modes) {
        return nodes.map((_, i) => {
          const path = pathFor(i, modes);
          const points = path?.length && polyline(path);
          return points ? { points, keys: directedKeys(path) } : null;
        });
      }
      if (line.modes & landTransportModes) line.calculated = calculate(line.modes);
      else if (!line.modes && new Set(nodes).size > 1) {
        const common = nodes.reduce(
          (mask, node) => mask & (graph.get(node) || []).reduce((bits, e) => bits | e.modes, 0),
          landTransportModes
        );
        const candidates = [ROAD_MODES, tramModes, RAIL_MODES].map((mask) => mask & common).filter(Boolean);
        const matches = candidates
          .map((modes) => ({ modes, paths: calculate(modes) }))
          .filter(({ paths }) => (candidates.length === 1 ? paths.some(Boolean) : paths.every(Boolean)));
        if (matches.length === 1) {
          line.inferredModes = matches[0].modes;
          line.calculated = matches[0].paths;
        }
      }
    }

    for (const l of lines) for (const stop of l.stops) delete stop.alternatives;
    return buildRouteDocument({ ...map, lines }, solver?.free);
  }
  return { existingLines, query, warnings };
}
export async function calculateSavedRoutes(map, report) {
  if (!map.routingFacts) return;
  if (!map.routingFacts.lines.length) {
    map.routes = buildRouteDocument({ ...map, lines: [] });
  } else {
    const session = await prepareRouting(map);
    report?.('路网就绪，正在计算运营线路');
    map.routes = session.existingLines();
    if (session.warnings.length) (map.warnings ??= []).push(...session.warnings);
  }
  map.routeCacheVersion = 1;
  report?.('线路计算完成');
}
