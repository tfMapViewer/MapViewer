import { landmarks } from './landmark-definitions.ts';
import type { FacilityRecord, FacilitySlot, MapData } from '../shared/types.ts';
import type { LandmarkDefinition, LandmarkPlan, PlacedLandmark } from './types.ts';

interface LandmarkModelEntry {
  landmark: LandmarkDefinition;
  plan: LandmarkPlan;
}

const constructions = new Map<string, LandmarkDefinition>();
const models = new Map<string, LandmarkModelEntry>();

function register<T>(index: Map<string, T>, scope: string, path: string, value: T): void {
  // Base archives omit the mount directory in their manifest paths.
  const mounted = path.startsWith('landmarks/') ? path : 'landmarks/' + path;
  for (const key of new Set([path, mounted])) {
    index.set(key, value);
    index.set(scope + '::/' + key, value);
    index.set('::/' + key, value);
  }
}

for (const landmark of landmarks) {
  register(constructions, landmark.scope, landmark.construction, landmark);
  const plans = landmark.stages ? Object.values(landmark.stages) : landmark.main ? [landmark.main] : [];
  for (const plan of plans) {
    register(models, landmark.scope, plan.model, { landmark, plan });
  }
}

export const landmarkConstruction = (path: string): LandmarkDefinition | undefined => constructions.get(path);
export const landmarkModel = (path: string): LandmarkModelEntry | undefined => models.get(path);

const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
// headquarter.script encodes the module grid (8 m) and quarter-turn in its slot ID.
function mainSlot(slots?: FacilitySlot[]): number[] | null {
  if (!slots?.length) return identity;
  const slot = slots.find(([, name]) => /^(?:(?:base)?::\/)?(?:landmarks\/)?hq\/modules\/hq_main\.module$/.test(name));
  if (!slot) return null;
  const id = slot[0], angle = (Math.floor(id / 4) % 4) * Math.PI / 2;
  const cells = Math.floor(id / (4 * 4 * 20));
  const cos = Math.round(Math.cos(angle)), sin = Math.round(Math.sin(angle));
  return [cos, sin, 0, 0, -sin, cos, 0, 0, 0, 0, 1, 0, (cells % 200 - 100) * 8, (Math.floor(cells / 200) - 100) * 8, 0, 1];
}

function fromConstruction(p: Pick<FacilityRecord, 'x' | 'y' | 'axes'>, m: number[]): { x: number; y: number; axes: number[] } {
  const [a, b, c, d, zx = 0, zy = 0] = p.axes;
  // Project the composed 3D matrix onto world XY, including local height on a tilted site.
  const x = (i: number) => a * m[i] + c * m[i + 1] + zx * m[i + 2];
  const y = (i: number) => b * m[i] + d * m[i + 1] + zy * m[i + 2];
  return { x: p.x + x(12), y: p.y + y(12), axes: [x(0), y(0), x(4), y(4)] };
}

interface IndexedLandmarkInstance extends LandmarkModelEntry {
  path: string;
  x: number;
  y: number;
  axes: number[];
  claimed?: boolean;
}

export function placedLandmarks(map: Pick<MapData, 'models' | 'instances' | 'fac'>): PlacedLandmark[] {
  const instances: IndexedLandmarkInstance[] = [];
  const modelList = map.models || [];
  const entries = modelList.map(landmarkModel);
  for (const [model, x, y, a, b, c, d] of map.instances || []) {
    const entry = entries[model];
    if (entry) instances.push({ ...entry, path: modelList[model], x, y, axes: [a, b, c, d] });
  }
  const result: PlacedLandmark[] = [];
  for (const p of map.fac) {
    const landmark = landmarkConstruction(p.path);
    if (!landmark) continue;
    const stage = p.level != null ? landmark.stages?.[p.level] : undefined;
    const local = landmark.main ? mainSlot(p.slots) : stage?.modelToConstruction;
    const plan = landmark.main ? (local ? landmark.main : null) : stage;
    const pose = fromConstruction(p, local || identity);
    // Positions are rounded in published payloads. Only reconcile instances of the
    // same site; a different site's model cannot confirm this construction's level.
    const nearby = instances.filter(s => s.landmark === landmark && !s.claimed && Math.hypot(s.x - pose.x, s.y - pose.y) < 1);
    const instance = nearby.find(s => s.plan === plan);
    for (const s of nearby) s.claimed = true;
    result.push({
      ...p,
      ...pose,
      ...(landmark.main && p.slots?.length && { hqSite: p }),
      ...(instance && { x: instance.x, y: instance.y, axes: instance.axes }),
      landmark,
      plan,
    });
  }
  for (const s of instances) {
    if (s.claimed) continue;
    // A model alone locates the site, but does not establish its construction level.
    result.push({
      path: s.path,
      x: s.x,
      y: s.y,
      axes: s.axes,
      landmark: s.landmark,
      plan: s.landmark.main,
    });
  }
  return result;
}
