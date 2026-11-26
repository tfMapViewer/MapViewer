import type { PlotSurfaceId } from '../shared/types.ts';

// Surface colour is a viewer styling choice. Geometry and the surface kind come from the save.
export const plotSurfaces: Readonly<Record<PlotSurfaceId, string>> = Object.freeze({
  asphalt: '#918d80',
  gravel: '#b5afa2',
  quay: '#b4afa1',
  warehouse: '#bdb39b',
  depot: '#a5a094',
  slipway: 'rgba(157,151,135,.48)',
  stone: 'rgba(138,131,119,.65)',
  soil: 'rgba(150,119,84,.55)',
  crop: 'rgba(186,161,89,.54)',
  forest: 'rgba(94,124,80,.47)',
});
