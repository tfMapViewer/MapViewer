import { landmarkIds } from './landmark-ids.ts';
import type { LandmarkIdentity } from './landmark-ids.ts';

export type { LandmarkIdentity };

const constructions = new Map<string, LandmarkIdentity>();
const models = new Set<string>();

function registerMap<T>(index: Map<string, T>, scope: string, path: string, value: T): void {
  const mounted = path.startsWith('landmarks/') ? path : 'landmarks/' + path;
  for (const key of new Set([path, mounted])) {
    index.set(key, value);
    index.set(scope + '::/' + key, value);
    index.set('::/' + key, value);
  }
}

function registerSet(index: Set<string>, scope: string, path: string): void {
  const mounted = path.startsWith('landmarks/') ? path : 'landmarks/' + path;
  for (const key of new Set([path, mounted])) {
    index.add(key);
    index.add(scope + '::/' + key);
    index.add('::/' + key);
  }
}

for (const landmark of landmarkIds) {
  registerMap(constructions, landmark.scope, landmark.construction, landmark);
  for (const model of landmark.models) {
    registerSet(models, landmark.scope, model);
  }
}

export const landmarkIdentity = (path: string): LandmarkIdentity | undefined => constructions.get(path);
export const isLandmarkConstruction = (path: string): boolean => constructions.has(path);
export const isLandmarkModel = (path: string): boolean => models.has(path);
