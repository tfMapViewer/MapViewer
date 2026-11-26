import type { PlotSurfaceId } from './types.ts';

export const PLOT_SURFACE_IDS: readonly PlotSurfaceId[] = Object.freeze([
  'asphalt',
  'gravel',
  'quay',
  'warehouse',
  'depot',
  'slipway',
  'stone',
  'soil',
  'crop',
  'forest',
]);

const surfaceIdSet = new Set<string>(PLOT_SURFACE_IDS);

export function isPlotSurfaceId(id: string): id is PlotSurfaceId {
  return surfaceIdSet.has(id);
}

export function industrialSurface(type: string): PlotSurfaceId | undefined {
  if (['quarry', 'clay_pit', 'sand_pit', 'iron_ore_mine', 'coal_mine'].includes(type)) return 'stone';
  if (type === 'oil_well') return 'soil';
  if (type === 'forest') return 'forest';
  return undefined;
}
