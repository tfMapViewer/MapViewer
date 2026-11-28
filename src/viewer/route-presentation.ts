import { englishSite } from './site-language.ts';
import { transportSeam } from './transport-seam.ts';
import { AIR_MODES, HELI_MODES, RAIL_MODES, TRAM_MODES, WATER_MODES } from '../shared/route-data.ts';
import type { RouteEstimateLeg, RouteLeg, RouteLine, RouteStop } from '../shared/types.ts';

export type LineModeKey = 'rail' | 'bus' | 'truck' | 'road' | 'tram' | 'water' | 'air' | 'heli' | 'unknown';

export const LINE_MODE_KEYS: readonly [key: Exclude<LineModeKey, 'road' | 'unknown'>, mask: number][] = [
  ['rail', RAIL_MODES],
  ['bus', 8],
  ['truck', 16],
  ['tram', TRAM_MODES],
  ['water', WATER_MODES],
  ['air', AIR_MODES],
  ['heli', HELI_MODES],
];

const LINE_MODE_LABELS: Record<LineModeKey, readonly [zh: string, en: string]> = {
  rail: ['铁路', 'Rail'],
  bus: ['公交', 'Bus'],
  truck: ['货车', 'Truck'],
  road: ['道路', 'Road'],
  tram: ['有轨电车', 'Tram'],
  water: ['水运', 'Water'],
  air: ['航空', 'Air'],
  heli: ['直升机', 'Helicopter'],
  unknown: ['未分类', 'Other'],
};

export const LINE_MODE_CATALOG: readonly [label: string, mask: number][] = LINE_MODE_KEYS.map(
  ([key, mask]) => [LINE_MODE_LABELS[key][0], mask],
);

export type RouteSegmentKind = 'observed' | 'estimate' | 'history';

export interface ResolvedLegSegment {
  kind: RouteSegmentKind;
  extent?: 'full' | 'partial';
  profile?: RouteEstimateLeg['profile'];
  method?: string;
  date?: string;
  xy: number[];
  keys?: (number | null)[];
}

export type LineEndpointRoleKey = 'start' | 'end' | 'terminal';

export interface LineEndpoint {
  key: LineEndpointRoleKey;
  role: string;
  index: number;
  stop: RouteStop;
}

export interface LineRenderVisibility {
  showEstimate?: boolean;
  showHistory?: boolean;
}

export function lineModeLabel(key: LineModeKey, english = englishSite): string {
  const pair = LINE_MODE_LABELS[key] ?? LINE_MODE_LABELS.unknown;
  return english ? pair[1] : pair[0];
}

export function contrastInk(hex: string): string {
  const m = hex.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return '#ffffff';
  const r = parseInt(m[1], 16), g = parseInt(m[2], 16), b = parseInt(m[3], 16);
  return (r * 299 + g * 587 + b * 114) / 1000 > 165 ? '#141a1d' : '#ffffff';
}

export function stopPosition(stop: RouteStop): [number, number] | null {
  if (stop.platform && Number.isFinite(stop.platform[0]) && Number.isFinite(stop.platform[1])) {
    return stop.platform;
  }
  if (stop.x !== undefined && stop.y !== undefined && Number.isFinite(stop.x) && Number.isFinite(stop.y)) {
    return [stop.x, stop.y];
  }
  return null;
}

export function sameStopPlatform(a: RouteStop, b: RouteStop): boolean {
  return a.id === b.id && a.station === b.station && a.terminal === b.terminal;
}

export function lineEndpoints(line: RouteLine, english = englishSite): LineEndpoint[] {
  const first = line.stops[0];
  if (!first) return [];
  const lastIndex = line.stops.length - 1;
  const last = line.stops[lastIndex];
  if (lastIndex === 0 || sameStopPlatform(first, last)) {
    return [{ key: 'terminal', role: english ? 'Terminal' : '首末站', index: 0, stop: first }];
  }
  return [
    { key: 'start', role: english ? 'Origin' : '首站', index: 0, stop: first },
    { key: 'end', role: english ? 'Destination' : '末站', index: lastIndex, stop: last },
  ];
}

export function lineModeKeys(line: RouteLine): LineModeKey[] {
  const kinds = LINE_MODE_KEYS.filter(([, mask]) => (line.modes & mask) !== 0).map(([key]) => key);
  if (kinds.length) return kinds;
  // Save modes can be 0; infer fallback category from leg estimate profile/method.
  const inferred = new Set<LineModeKey>();
  for (const leg of line.legs) {
    if (leg.estimate?.profile === 'rail') inferred.add('rail');
    else if (leg.estimate?.profile === 'tram') inferred.add('tram');
    else if (leg.estimate?.profile === 'road') inferred.add('road');
    else if (leg.estimate?.method === 'water-grid') inferred.add('water');
  }
  return inferred.size ? [...inferred] : ['unknown'];
}

export function lineCategories(line: RouteLine, english = englishSite): string[] {
  return lineModeKeys(line).map(key => lineModeLabel(key, english));
}

export function isLocalBusOrTramLine(line: RouteLine): boolean {
  if (line.modes & (RAIL_MODES | WATER_MODES | AIR_MODES | HELI_MODES)) return false;
  if (line.modes & (8 | TRAM_MODES)) return true;
  if (line.modes === 0 && line.legs.some(l => l.estimate?.profile === 'tram')) return true;
  return false;
}

export function isOverviewFoldedLine(line: RouteLine): boolean {
  if (line.modes & (AIR_MODES | HELI_MODES)) return true;
  return isLocalBusOrTramLine(line);
}

export function resolveLegSegments(
  leg: RouteLeg,
  { showEstimate = true, showHistory = true }: LineRenderVisibility = {},
): ResolvedLegSegment[] {
  const out: ResolvedLegSegment[] = [];
  const hasFullObserved = leg.observed?.extent === 'full' && leg.observed.xy.length >= 4;

  // Draw estimate/history underneath partial observed traces when enabled.
  if (!hasFullObserved) {
    if (showEstimate && leg.estimate && leg.estimate.xy.length >= 4) {
      out.push({
        kind: 'estimate',
        profile: leg.estimate.profile,
        method: leg.estimate.method,
        xy: transportSeam(leg)?.prefix ?? leg.estimate.xy,
        keys: leg.estimate.keys,
      });
    } else if (showHistory && leg.history && leg.history.xy.length >= 4) {
      out.push({
        kind: 'history',
        method: leg.history.method,
        date: leg.history.date,
        xy: leg.history.xy,
      });
    }
  }

  if (leg.observed && leg.observed.xy.length >= 4) {
    out.push({
      kind: 'observed',
      extent: leg.observed.extent,
      xy: leg.observed.xy,
      keys: leg.observed.keys,
    });
  }

  const suffix = showEstimate && transportSeam(leg)?.suffix;
  if (suffix && leg.estimate) out.push({kind:'estimate', profile:leg.estimate.profile, method:leg.estimate.method, xy:suffix});
  return out;
}

export function legProvenanceSummary(
  leg: RouteLeg | undefined,
  english = englishSite,
): {
  kind: RouteSegmentKind | 'missing';
  label: string;
  detail: string;
} {
  const t = (zh: string, en: string) => (english ? en : zh);
  if (!leg) {
    return {
      kind: 'missing',
      label: t('缺少路径', 'No path'),
      detail: t('此区间暂无可用轨迹', 'No route geometry available for this leg'),
    };
  }
  if (leg.observed?.extent === 'full') {
    return {
      kind: 'observed',
      label: t('存档轨迹', 'Saved path'),
      detail: t('当前存档车辆完整行驶记录', 'Complete recorded vehicle path from this save'),
    };
  }
  if (leg.observed?.extent === 'partial') {
    if (leg.estimate) {
      return {
        kind: 'estimate',
        label: t('局部+算法', 'Partial + routed'),
        detail: t('包含当前存档局部轨迹，其余由算法计算补全', 'Partial saved path completed by network routing'),
      };
    }
    if (leg.history) {
      return {
        kind: 'history',
        label: t('局部+历史', 'Partial + history'),
        detail: t(
          `包含局部轨迹，并参考历史存档（${leg.history.date}）推断`,
          `Partial saved path inferred with history (${leg.history.date})`,
        ),
      };
    }
    return {
      kind: 'observed',
      label: t('局部轨迹', 'Partial path'),
      detail: t('仅包含当前存档中的车辆局部轨迹', 'Only a partial recorded vehicle path exists in this save'),
    };
  }
  if (leg.estimate) {
    const suffixZh = leg.estimate.method === 'water-grid' ? '（水运估线）' : '';
    const suffixEn = leg.estimate.method === 'water-grid' ? ' (water grid)' : '';
    return {
      kind: 'estimate',
      label: t('算法计算', 'Routed'),
      detail: t(`基于存档路网算法计算${suffixZh}`, `Calculated from the saved transport network${suffixEn}`),
    };
  }
  if (leg.history) {
    return {
      kind: 'history',
      label: t('历史推断', 'Historical'),
      detail: t(`基于历史存档（${leg.history.date}）推断`, `Inferred from an earlier save (${leg.history.date})`),
    };
  }
  return {
    kind: 'missing',
    label: t('缺少路径', 'No path'),
    detail: t('未能匹配车辆轨迹或计算出路径', 'Could not match a vehicle path or compute a route'),
  };
}

export function polylineLengthMetres(xy: number[]): number {
  let total = 0;
  for (let i = 2; i < xy.length; i += 2) {
    total += Math.hypot(xy[i] - xy[i - 2], xy[i + 1] - xy[i - 1]);
  }
  return total;
}

export function lineLengthMetres(line: RouteLine, options: LineRenderVisibility = {}): number {
  let total = 0;
  for (const leg of line.legs) {
    const segs = resolveLegSegments(leg, options);
    // Prefer full observed, else estimate/history, else partial observed so we do not double-count overlapping partial + estimate.
    const primary =
      segs.find(s => s.kind === 'observed' && s.extent === 'full')
      ?? segs.find(s => s.kind === 'estimate')
      ?? segs.find(s => s.kind === 'history')
      ?? segs[0];
    if (primary?.kind === 'estimate' && transportSeam(leg)) {
      for (const seg of segs) total += polylineLengthMetres(seg.xy);
    } else if (primary) total += polylineLengthMetres(primary.xy);
  }
  return total;
}
