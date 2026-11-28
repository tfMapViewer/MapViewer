import type { MapData, RouteDocument, RouteEstimateLeg, RouteStop, RouteWaypoint } from '../shared/types.ts';
export interface RoutingQuery {
  from: number | Pick<RouteStop, 'id' | 'station' | 'terminal'>;
  to: number | Pick<RouteStop, 'id' | 'station' | 'terminal'>;
  modes: number;
  via?: RouteWaypoint[];
  multiple?: boolean;
}
export type RoutingQueryResult =
  | { status: 'missing' | 'unreachable' }
  | ({ status: 'ok' } & RouteEstimateLeg);
export function prepareRouting(map: MapData): Promise<{
  query(query: RoutingQuery): RoutingQueryResult;
  existingLines(): RouteDocument;
  warnings: string[];
}>;
export function calculateSavedRoutes(map: MapData, report?: (stage: string) => void): Promise<void>;
