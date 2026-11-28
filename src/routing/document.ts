import type { RouteDocument, RouteEstimateLeg, RouteLeg, RouteLine, RouteWaypoint } from '../shared/types.ts';
import { RAIL_MODES, ROAD_MODES, TRAM_MODES, WATER_MODES } from '../shared/route-data.ts';

type MeasuredPath = {points: number[]; keys?: (number | null)[]; inferredJoins?: number[]; source: string; confirmedFrom?: number};
interface ExtractedLine extends Omit<RouteLine, 'legs'> {
  inferredModes?: number;
  observed?: (MeasuredPath | null)[];
  calculated?: ({points: number[]; keys: number[]} | null)[];
  freeVia?: RouteWaypoint[][];
  freeAccess?: {depart: Gate[]; arrive: Gate[]}[];
  turnRadii?: (number | undefined)[];
  departureLengths?: (number | undefined)[];
}
interface Gate {
  gate: number;
  end: [number, number];
  heading?: number[];
  surface: number[];
  stripLength: number;
  taxiLength: number;
}
interface FreeNetwork {
  find(mode: number, from: Gate[], to: Gate[], via: RouteWaypoint[], radius?: number, departure?: number): RouteEstimateLeg | null;
  waterPath(points: number[][]): RouteEstimateLeg | null;
}
interface RouteFacts {
  sourceSha256: string;
  version: number;
  date: string | null;
  lines: ExtractedLine[];
}
export function buildRouteDocument(map: RouteFacts, free?: FreeNetwork): RouteDocument {
  const warnings: string[] = [];
  const lines = map.lines.map(line => {
    const legs = line.stops.length < 2 ? [] : line.stops.map((stop,i) => {
      const to = (i+1) % line.stops.length;
      const leg: RouteLeg = {from:i, to};
      const saved = line.observed?.[i];
      if (saved?.source === 'vehicle' || saved?.source === 'vehicle-section') {
        leg.observed = {extent:saved.source === 'vehicle' ? 'full' : 'partial', xy:saved.points};
        if (saved.keys) leg.observed.keys = saved.keys;
        if (saved.inferredJoins?.length) leg.observed.interpolatedBeforeEdge = saved.inferredJoins;
      } else if (saved?.confirmedFrom !== undefined) {
        leg.observed = {extent:'partial', xy:saved.points.slice(saved.confirmedFrom)};
      }
      const route = line.calculated?.[i];
      if (route) leg.estimate = {profile:landMode(line.modes || line.inferredModes || 0), xy:route.points, keys:route.keys};
      else {
        const via = line.freeVia?.[i] || stop.waypoints || [];
        const departures=line.freeAccess?.[i]?.depart, arrivals=line.freeAccess?.[to]?.arrive;
        if(departures?.length && arrivals?.length){
          const route=free?.find(line.modes,departures,arrivals,via,line.turnRadii?.[i],line.departureLengths?.[i]);
          if(route)leg.estimate=route;
          return leg;
        }
        const end = line.stops[to].platform;
        if ((line.modes & WATER_MODES) && !(line.modes & ~WATER_MODES) && stop.platform && end &&
            via.every(v=>Number.isFinite(v.x) && Number.isFinite(v.y))) {
          const route = free?.waterPath([stop.platform,...via.map(v=>[v.x!,v.y!]),end]);
          if (route) leg.estimate = {profile:'water',...route};
        }
      }
      return leg;
    });
    return {id:line.id, name:line.name, modes:line.modes, color:line.color, stops:line.stops, legs};
  });
  const missing = lines.filter(l=>landMode(l.modes)).reduce((n,l)=>n+l.legs.filter(v=>!v.estimate).length,0);
  if (missing) warnings.push(`有 ${missing} 个陆路区间未能计算路径`);
  return {schemaVersion:1, hash:map.sourceSha256, date:map.date, version:map.version, warnings, lines};

}

function landMode(modes: number) {
  if (modes & RAIL_MODES) return 'rail';
  if (modes & TRAM_MODES) return 'tram';
  if (modes & ROAD_MODES) return 'road';
}
