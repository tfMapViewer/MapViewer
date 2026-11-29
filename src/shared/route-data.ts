import { PayloadError } from './map-compression.ts';
import type {
  RouteDocument,
  RouteEstimateLeg,
  RouteHistoryLeg,
  RouteLeg,
  RouteLine,
  RouteObservedLeg,
  RouteStop,
  RouteWaypoint,
} from './types.ts';

// TransportMode bit positions match TF3 build 40408 (including street-running & dedicated trams).
export const TRAM_MODES = (1 << 5) | (1 << 6) | (1 << 14) | (1 << 15);
export const ROAD_MODES = 8 | 16;
export const STREET_MODES = ROAD_MODES | TRAM_MODES;
export const RAIL_MODES = 384;
export const LAND_MODES = STREET_MODES | RAIL_MODES;
export const WATER_MODES = 1024 | 4096;
export const AIR_MODES = 512 | 2048;
export const HELI_MODES = 8192;
export const FREE_MODES = AIR_MODES | WATER_MODES | HELI_MODES;

// ---- Validation & compact lossless codec for share payloads (.tf3map) ----

const MAX_TOTAL_COORDS = 32 * 1024 * 1024;

function isPolyline(xy: unknown): xy is number[] {
  return Array.isArray(xy) && xy.length >= 4 && xy.length % 2 === 0 && xy.every(Number.isFinite);
}

function isSafeIntArray(arr: unknown): arr is number[] {
  return Array.isArray(arr) && arr.every(v => Number.isSafeInteger(v));
}

function isValidWaypoint(wp: unknown): wp is RouteWaypoint {
  if (!wp || typeof wp !== 'object' || Array.isArray(wp)) return false;
  const w = wp as RouteWaypoint;
  if (w.entity !== undefined && (!Number.isSafeInteger(w.entity) || w.entity < 0)) return false;
  if (w.edge !== undefined && (!Number.isSafeInteger(w.edge) || w.edge < 0)) return false;
  if (w.param !== undefined && !Number.isFinite(w.param)) return false;
  if (w.x !== undefined && !Number.isFinite(w.x)) return false;
  if (w.y !== undefined && !Number.isFinite(w.y)) return false;
  return true;
}

function isValidStop(stop: unknown): stop is RouteStop {
  if (!stop || typeof stop !== 'object' || Array.isArray(stop)) return false;
  const s = stop as RouteStop;
  if (!Number.isSafeInteger(s.id) || s.id < 0 || typeof s.name !== 'string') return false;
  if (s.station !== undefined && (!Number.isSafeInteger(s.station) || s.station < 0)) return false;
  if (s.terminal !== undefined && (!Number.isSafeInteger(s.terminal) || s.terminal < 0)) return false;
  if ((s.x !== undefined || s.y !== undefined) && !(Number.isFinite(s.x) && Number.isFinite(s.y))) return false;
  if (s.platform !== undefined && !(Array.isArray(s.platform) && s.platform.length === 2 && s.platform.every(Number.isFinite))) {
    return false;
  }
  if (s.waypoints !== undefined && (!Array.isArray(s.waypoints) || !s.waypoints.every(isValidWaypoint))) return false;
  return true;
}

function isValidObserved(obs: unknown): obs is RouteObservedLeg {
  if (!obs || typeof obs !== 'object' || Array.isArray(obs)) return false;
  const o = obs as RouteObservedLeg;
  if ((o.extent !== 'full' && o.extent !== 'partial') || !isPolyline(o.xy)) return false;
  if (o.keys !== undefined && (!Array.isArray(o.keys) || !o.keys.every(k => k === null || Number.isSafeInteger(k)))) return false;
  if (o.interpolatedBeforeEdge !== undefined && !isSafeIntArray(o.interpolatedBeforeEdge)) return false;
  return true;
}

function isValidEstimate(est: unknown): est is RouteEstimateLeg {
  if (!est || typeof est !== 'object' || Array.isArray(est)) return false;
  const e = est as RouteEstimateLeg;
  if (!isPolyline(e.xy)) return false;
  if (e.profile !== undefined && !['rail','road','tram','air','helicopter','water'].includes(e.profile)) return false;
  if (e.method !== undefined && typeof e.method !== 'string') return false;
  if (e.keys !== undefined && !isSafeIntArray(e.keys)) return false;
  if (e.anchorGapMeters !== undefined && (!Array.isArray(e.anchorGapMeters) || !e.anchorGapMeters.every(Number.isFinite))) {
    return false;
  }
  if (e.gates !== undefined && (!isSafeIntArray(e.gates) || e.gates.length !== 2)) return false;
  if (e.turnRadiusMeters !== undefined && !Number.isFinite(e.turnRadiusMeters)) return false;
  if (e.departureMeters !== undefined && !Number.isFinite(e.departureMeters)) return false;
  if (e.exactAnchors !== undefined && typeof e.exactAnchors !== 'boolean') return false;
  if (e.radiusSource !== undefined && !['default','other-leg'].includes(e.radiusSource)) return false;
  if (e.departureSource !== undefined && e.departureSource !== 'other-leg') return false;
  return true;
}

function isValidHistory(hist: unknown): hist is RouteHistoryLeg {
  if (!hist || typeof hist !== 'object' || Array.isArray(hist)) return false;
  const h = hist as RouteHistoryLeg;
  return (
    typeof h.method === 'string'
    && typeof h.date === 'string'
    && typeof h.sourceHash === 'string'
    && isPolyline(h.xy)
  );
}

function validRouteHeader(doc: unknown): doc is RouteDocument {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return false;
  const d = doc as RouteDocument;
  if (d.schemaVersion !== 1 || !Array.isArray(d.lines)) return false;
  if (d.hash !== undefined && typeof d.hash !== 'string') return false;
  if (d.date !== undefined && d.date !== null && typeof d.date !== 'string') return false;
  if (d.version !== undefined && !Number.isInteger(d.version)) return false;
  if (d.warnings !== undefined && (!Array.isArray(d.warnings) || !d.warnings.every(w => typeof w === 'string'))) return false;

  return true;
}

function validRouteLine(line: RouteLine): boolean {
  if (!line || typeof line !== 'object' || Array.isArray(line)) return false;
  if (
    !Number.isSafeInteger(line.id) || line.id < 0
    || typeof line.name !== 'string'
    || typeof line.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(line.color)
    || !Number.isInteger(line.modes) || line.modes < 0 || line.modes > 0xffffffff
    || !Array.isArray(line.stops) || !Array.isArray(line.legs)
  ) return false;
  return true;
}

function validRouteLeg(leg: RouteLeg, line: RouteLine): boolean {
  if (!leg || typeof leg !== 'object' || Array.isArray(leg)) return false;
  if (
    !Number.isInteger(leg.from) || leg.from < 0 || leg.from >= line.stops.length
    || !Number.isInteger(leg.to) || leg.to < 0 || leg.to >= line.stops.length
  ) return false;
  if (leg.observed !== undefined) {
    if (!isValidObserved(leg.observed)) return false;
  }
  if (leg.estimate !== undefined) {
    if (!isValidEstimate(leg.estimate)) return false;
  }
  if (leg.history !== undefined) {
    if (!isValidHistory(leg.history)) return false;
  }
  return true;
}

export function validateRouteDocument(doc: unknown): doc is RouteDocument {
  if (!validRouteHeader(doc)) return false;
  const ids = new Set<number>();
  let totalCoords = 0;
  for (const line of doc.lines) {
    if (!validRouteLine(line) || ids.has(line.id) || !line.stops.every(isValidStop)) return false;
    ids.add(line.id);
    for (const leg of line.legs) {
      if (!validRouteLeg(leg, line)) return false;
      totalCoords += (leg.observed?.xy.length ?? 0) + (leg.estimate?.xy.length ?? 0) + (leg.history?.xy.length ?? 0);
      if (totalCoords > MAX_TOTAL_COORDS) return false;
    }
  }
  return true;
}

type PackedPolyline = number[] | [null, ...number[]];

function encodePolyline(xy: number[]): PackedPolyline {
  const integral = xy.every(v => Number.isSafeInteger(v * 10) && (v * 10) / 10 === v && Math.abs(v * 10) <= 0x7fffffff);
  if (!integral) return [null, ...xy];
  const prev = [0, 0], delta = [0, 0];
  return xy.map((v, j) => {
    const axis = j & 1, coord = Math.round(v * 10), d = coord - prev[axis], dd = d - delta[axis];
    prev[axis] = coord; delta[axis] = d;
    return dd;
  });
}

function readPolyline(raw: unknown, emit?: (coord: number) => void): number {
  if (!Array.isArray(raw)) return badRoute();
  const literal = raw[0] === null;
  const offset = Number(literal), length = raw.length - offset;
  if (length < 4 || length % 2 !== 0) return badRoute();
  const xy = [0, 0], delta = [0, 0];
  for (let i = 0; i < length; i++) {
    let coord = raw[i + offset];
    if (literal) {
      if (!Number.isFinite(coord)) return badRoute();
    } else {
      if (!Number.isSafeInteger(coord)) return badRoute();
      const axis = i & 1;
      delta[axis] += coord;
      xy[axis] += delta[axis];
      if (!Number.isSafeInteger(xy[axis])) return badRoute();
      coord = xy[axis] / 10;
    }
    emit?.(coord);
  }
  return length;
}

function decodePolyline(raw: unknown): number[] {
  const xy: number[] = [];
  readPolyline(raw, coord => xy.push(coord));
  return xy;
}

export interface PackedRouteDocument {
  v: 1;
  hash?: string;
  date?: string | null;
  version?: number;
  warnings?: string[];
  stops: RouteStop[];
  polys: PackedPolyline[];
  lines: [
    id: number,
    name: string,
    color: string,
    modes: number,
    stopRefs: number[],
    legs: PackedRouteLeg[],
  ][];
}

interface PackedRouteLeg {
  f: number;
  t: number;
  o?: { e: 'full' | 'partial'; p: number; k?: (number | null)[]; j?: number[] };
  e?: { p: number; pr?: RouteEstimateLeg['profile']; m?: string; k?: number[]; g?: number[] } & Pick<RouteEstimateLeg, 'gates' | 'turnRadiusMeters' | 'radiusSource' | 'departureMeters' | 'departureSource' | 'exactAnchors'>;
  h?: { p: number; m: string; d: string; s: string };
}

export function packRouteDocument(doc: RouteDocument): PackedRouteDocument {
  if (!validateRouteDocument(doc)) throw new PayloadError('地图线路数据损坏');
  const stops: RouteStop[] = [];
  const stopIndex = new Map<string, number>();
  const polys: PackedPolyline[] = [];
  const polyIndex = new Map<string, number>();

  const internStop = (stop: RouteStop): number => {
    const key = JSON.stringify(stop);
    let idx = stopIndex.get(key);
    if (idx === undefined) {
      idx = stops.length;
      stopIndex.set(key, idx);
      stops.push(stop);
    }
    return idx;
  };

  const internPoly = (xy: number[]): number => {
    const key = xy.join(',');
    let idx = polyIndex.get(key);
    if (idx === undefined) {
      idx = polys.length;
      polyIndex.set(key, idx);
      polys.push(encodePolyline(xy));
    }
    return idx;
  };

  const lines: PackedRouteDocument['lines'] = doc.lines.map(line => {
    const stopRefs = line.stops.map(internStop);
    const legs: PackedRouteLeg[] = line.legs.map(leg => {
      const packed: PackedRouteLeg = { f: leg.from, t: leg.to };
      if (leg.observed) {
        packed.o = {
          e: leg.observed.extent,
          p: internPoly(leg.observed.xy),
          ...(leg.observed.keys && { k: leg.observed.keys }),
          ...(leg.observed.interpolatedBeforeEdge && { j: leg.observed.interpolatedBeforeEdge }),
        };
      }
      if (leg.estimate) {
        packed.e = {
          p: internPoly(leg.estimate.xy),
          ...(leg.estimate.profile && { pr: leg.estimate.profile }),
          ...(leg.estimate.method && { m: leg.estimate.method }),
          ...(leg.estimate.keys && { k: leg.estimate.keys }),
          ...(leg.estimate.gates !== undefined && { gates: leg.estimate.gates }),
          ...(leg.estimate.turnRadiusMeters !== undefined && { turnRadiusMeters: leg.estimate.turnRadiusMeters }),
          ...(leg.estimate.radiusSource !== undefined && { radiusSource: leg.estimate.radiusSource }),
          ...(leg.estimate.departureMeters !== undefined && { departureMeters: leg.estimate.departureMeters }),
          ...(leg.estimate.departureSource !== undefined && { departureSource: leg.estimate.departureSource }),
          ...(leg.estimate.exactAnchors !== undefined && { exactAnchors: leg.estimate.exactAnchors }),
          ...(leg.estimate.anchorGapMeters && { g: leg.estimate.anchorGapMeters }),
        };
      }
      if (leg.history) {
        packed.h = {
          p: internPoly(leg.history.xy),
          m: leg.history.method,
          d: leg.history.date,
          s: leg.history.sourceHash,
        };
      }
      return packed;
    });
    return [line.id, line.name, line.color, line.modes, stopRefs, legs];
  });

  return {
    v: 1,
    ...(doc.hash !== undefined && { hash: doc.hash }),
    ...(doc.date !== undefined && { date: doc.date }),
    ...(doc.version !== undefined && { version: doc.version }),
    ...(doc.warnings !== undefined && { warnings: doc.warnings }),
    stops,
    polys,
    lines,
  };
}

const badRoute = (): never => { throw new PayloadError('地图线路数据损坏'); };

function unpackRouteLine(
  row: PackedRouteDocument['lines'][number],
  stopAt: (index: number) => RouteStop,
  polyAt: (index: number) => number[],
): RouteLine {
  if (!Array.isArray(row) || row.length !== 6) badRoute();
  const [id, name, color, modes, stopRefs, rawLegs] = row;
  if (!Array.isArray(stopRefs) || !Array.isArray(rawLegs)) badRoute();
  const stops = stopRefs.map(stopAt);
  const legs: RouteLeg[] = rawLegs.map(rl => {
    if (!rl || typeof rl !== 'object' || Array.isArray(rl)) badRoute();
    const leg: RouteLeg = { from: rl.f, to: rl.t };
    if (rl.o !== undefined) {
      if (!rl.o || typeof rl.o !== 'object' || Array.isArray(rl.o)) badRoute();
      leg.observed = {
        extent: rl.o.e,
        xy: polyAt(rl.o.p),
        ...(rl.o.k !== undefined && { keys: rl.o.k }),
        ...(rl.o.j !== undefined && { interpolatedBeforeEdge: rl.o.j }),
      };
    }
    if (rl.e !== undefined) {
      if (!rl.e || typeof rl.e !== 'object' || Array.isArray(rl.e)) badRoute();
      leg.estimate = {
        xy: polyAt(rl.e.p),
        ...(rl.e.pr !== undefined && { profile: rl.e.pr }),
        ...(rl.e.m !== undefined && { method: rl.e.m }),
        ...(rl.e.k !== undefined && { keys: rl.e.k }),
        ...(rl.e.gates !== undefined && { gates: rl.e.gates }),
        ...(rl.e.turnRadiusMeters !== undefined && { turnRadiusMeters: rl.e.turnRadiusMeters }),
        ...(rl.e.radiusSource !== undefined && { radiusSource: rl.e.radiusSource }),
        ...(rl.e.departureMeters !== undefined && { departureMeters: rl.e.departureMeters }),
        ...(rl.e.departureSource !== undefined && { departureSource: rl.e.departureSource }),
        ...(rl.e.exactAnchors !== undefined && { exactAnchors: rl.e.exactAnchors }),
        ...(rl.e.g !== undefined && { anchorGapMeters: rl.e.g }),
      };
    }
    if (rl.h !== undefined) {
      if (!rl.h || typeof rl.h !== 'object' || Array.isArray(rl.h)) badRoute();
      leg.history = {
        xy: polyAt(rl.h.p),
        method: rl.h.m,
        date: rl.h.d,
        sourceHash: rl.h.s,
      };
    }
    return leg;
  });
  return { id, name, color, modes, stops, legs };
}

export function unpackRouteDocument(raw: unknown): RouteDocument {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) badRoute();
  const p = raw as PackedRouteDocument;
  if (p.v !== 1 || !Array.isArray(p.stops) || !Array.isArray(p.polys) || !Array.isArray(p.lines)) badRoute();

  const decodedPolys = p.polys.map(decodePolyline);
  let totalCoords = 0;
  const polyAt = (idx: unknown): number[] => {
    if (!Number.isSafeInteger(idx) || (idx as number) < 0 || (idx as number) >= decodedPolys.length) badRoute();
    const xy = decodedPolys[idx as number];
    totalCoords += xy.length;
    if (totalCoords > MAX_TOTAL_COORDS) badRoute();
    return xy;
  };

  const lines = p.lines.map(row => unpackRouteLine(row, ref => {
    if (!Number.isSafeInteger(ref) || ref < 0 || ref >= p.stops.length) badRoute();
    return p.stops[ref];
  }, polyAt));
  const doc: RouteDocument = {
    schemaVersion: 1,
    ...(p.hash !== undefined && { hash: p.hash }),
    ...(p.date !== undefined && { date: p.date }),
    ...(p.version !== undefined && { version: p.version }),
    ...(p.warnings !== undefined && { warnings: p.warnings }),
    lines,
  };
  if (!validateRouteDocument(doc)) badRoute();
  return doc;
}


// Only polyline lengths and reference counts survive each input record.
export function packedRouteValidator() {
  const ids = new Set<number>(), pendingPolys = new Map<number, number>();
  const lengths: number[] = [];
  const stubStop = { id: 0, name: '' }, stubPolyline = [0, 0, 0, 0];
  let stopCount = 0, maxStop = -1, totalCoords = 0, storedCoords = 0;
  const addCoords = (length: number) => {
    totalCoords += length;
    if (totalCoords > MAX_TOTAL_COORDS) badRoute();
  };
  return {
    stop(stop: unknown) {
      if (!isValidStop(stop)) badRoute();
      stopCount++;
    },
    polyline(raw: unknown) {
      const index = lengths.length, length = readPolyline(raw);
      storedCoords += length;
      if (storedCoords > MAX_TOTAL_COORDS) badRoute();
      const refs = pendingPolys.get(index);
      if (refs !== undefined) {
        addCoords(refs * length);
        pendingPolys.delete(index);
      }
      lengths.push(length);
    },
    line(row: PackedRouteDocument['lines'][number]) {
      const line = unpackRouteLine(row, ref => {
        if (!Number.isSafeInteger(ref) || ref < 0) badRoute();
        maxStop = Math.max(maxStop, ref);
        return stubStop;
      }, ref => {
        if (!Number.isSafeInteger(ref) || ref < 0) badRoute();
        if (ref < lengths.length) addCoords(lengths[ref]);
        else pendingPolys.set(ref, (pendingPolys.get(ref) ?? 0) + 1);
        return stubPolyline;
      });
      if (!validRouteLine(line) || ids.has(line.id) || !line.legs.every(leg => validRouteLeg(leg, line))) badRoute();
      ids.add(line.id);
    },
    finish(header: Omit<PackedRouteDocument, 'stops' | 'polys' | 'lines'>) {
      if (header.v !== 1 || !validRouteHeader({ ...header, schemaVersion: 1, lines: [] }) ||
          maxStop >= stopCount || pendingPolys.size) badRoute();
      return ids.size;
    },
  };
}
