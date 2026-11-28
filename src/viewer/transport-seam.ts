import { flightSeam, type Seam } from './flight-seam.ts';
import type { RouteDocument, RouteLeg, TerrainData } from '../shared/types.ts';

// Derived geometry for rendering only. Both saved sources remain independently available.
const seams = new WeakMap<RouteLeg, Seam>();
export const transportSeam = (leg: RouteLeg) => seams.get(leg);

function wetSegment(t: TerrainData, ax: number, ay: number, bx: number, by: number): boolean {
  if (!t.depthDm) return false;
  const wet = (x: number, y: number) => x >= 0 && y >= 0 && x < t.w && y < t.h && t.depthDm![y*t.w+x] >= 10;
  const x0 = (ax-t.left)/8, y0 = (t.top-ay)/8, x1 = (bx-t.left)/8, y1 = (t.top-by)/8;
  let x = Math.floor(x0), y = Math.floor(y0);
  const endX = Math.floor(x1), endY = Math.floor(y1);
  if (!wet(x,y) || !wet(endX,endY)) return false;
  const dx = x1-x0, dy = y1-y0, sx = Math.sign(dx), sy = Math.sign(dy);
  // Walk all crossed depth cells. On a diagonal corner also check both side cells.
  while (x !== endX || y !== endY) {
    const tx = x === endX ? Infinity : (x + Number(sx > 0) - x0)/dx;
    const ty = y === endY ? Infinity : (y + Number(sy > 0) - y0)/dy;
    if (tx === ty && (!wet(x+sx,y) || !wet(x,y+sy))) return false;
    if (tx <= ty) x += sx;
    if (ty <= tx) y += sy;
    if (!wet(x,y)) return false;
  }
  return true;
}

function prefixFor(leg: RouteLeg, terrain: TerrainData): number[] | undefined {
  const obs = leg.observed, est = leg.estimate;
  if (obs?.extent !== 'partial' || est?.method !== 'harbour-water-grid') return;
  const a = est.xy, b = obs.xy;
  if (a.length < 4 || b.length < 4) return;
  // Only join a confirmed arrival tail. Recorded coordinates are rounded to decimetres.
  if (Math.hypot(a.at(-2)!-b.at(-2)!,a.at(-1)!-b.at(-1)!) > 0.15) return;
  const [targetX,targetY] = b;
  let best = Infinity, index = -1, footX = 0, footY = 0;
  for (let i=0; i+3<a.length; i+=2) {
    const dx=a[i+2]-a[i], dy=a[i+3]-a[i+1], len2=dx*dx+dy*dy;
    if (!len2) continue;
    const u=Math.max(0,Math.min(1,((targetX-a[i])*dx+(targetY-a[i+1])*dy)/len2));
    const x=a[i]+u*dx, y=a[i+1]+u*dy, gap=Math.hypot(targetX-x,targetY-y);
    if (gap < best) { best=gap; index=i; footX=x; footY=y; }
  }
  if (index < 0) return;
  const prefix=a.slice(0,index+2);
  if (!wetSegment(terrain,a[index],a[index+1],targetX,targetY)) {
    if (!wetSegment(terrain,footX,footY,targetX,targetY)) return;
    prefix.push(footX,footY);
  }
  prefix.push(targetX,targetY);
  return prefix;
}

export function prepareTransportSeams(doc: RouteDocument | undefined, terrain: TerrainData): void {
  for (const line of doc?.lines ?? []) for (const leg of line.legs) {
    seams.delete(leg);
    // Ordered waypoints need independent evidence of which the vehicle already passed.
    if (line.stops[leg.from]?.waypoints?.length) continue;
    const prefix=prefixFor(leg,terrain);
    const seam = prefix ? {prefix} : flightSeam(leg);
    if (seam) seams.set(leg,seam);
  }
}
