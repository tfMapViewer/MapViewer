import type { RouteLeg } from '../shared/types.ts';

type Point = [number, number];
export interface Seam { prefix: number[]; suffix?: number[] }
const TAU = 2 * Math.PI;
const dist = (a: Point, b: Point) => Math.hypot(b[0]-a[0], b[1]-a[1]);
const point = (xy: number[], i: number): Point => [xy[i], xy[i+1]];
const bearing = (a: Point, b: Point) => Math.atan2(b[1]-a[1], b[0]-a[0]);
const offset = (p: Point, angle: number, length: number): Point =>
  [p[0]+length*Math.cos(angle), p[1]+length*Math.sin(angle)];
function sweep(from: number, to: number, sign: number) {
  const value = ((sign*(to-from)) % TAU + TAU) % TAU;
  return value > TAU-1e-9 ? 0 : value;
}
function arc(out: number[], center: Point, radius: number, start: number, sign: number, turn: number) {
  const steps = Math.min(2048, Math.ceil(turn*radius/24));
  for (let i=1; i<=steps; i++) out.push(...offset(center, start+sign*turn*i/steps, radius));
}

// Shortest feasible circle-tangent-circle connection between two directed points.
// Preserve the cached departure and enter the observed flight on its measured heading.
function fixedWing(a: Point, h: number, b: Point, k: number, radius: number) {
  let best: number[] | undefined, length = Infinity;
  for (const s of [-1,1]) for (const t of [-1,1]) {
    const c = offset(a,h+Math.PI/2,s*radius), d = offset(b,k+Math.PI/2,t*radius);
    const gap = dist(c,d), delta = (t-s)*radius;
    if (gap < 1e-6 || gap < Math.abs(delta)) continue;
    const normal = bearing(c,d)-Math.asin(delta/gap)+Math.PI/2;
    const p = offset(c,normal,-s*radius), q = offset(d,normal,-t*radius);
    const start = bearing(c,a), finish = bearing(d,q);
    const u = sweep(start,bearing(c,p),s), v = sweep(finish,bearing(d,b),t);
    const candidate = radius*(u+v)+dist(p,q);
    if (candidate >= length) continue;
    length = candidate;
    const xy: number[] = [];
    arc(xy,c,radius,start,s,u);
    xy.push(...q);
    arc(xy,d,radius,finish,t,v);
    xy.push(...b);
    best = xy;
  }
  return best;
}

function helicopter(a: Point, h: number, b: Point, k: number) {
  const length = dist(a,b), arm = Math.min(450,length/3);
  const c = offset(a,h,arm), d = offset(b,k,-arm);
  const xy: number[] = [];
  const steps = Math.min(2048,Math.max(2,Math.ceil(length/24)));
  for (let i=1; i<=steps; i++) {
    const t=i/steps, s=1-t;
    for (let j=0;j<2;j++) xy.push(s*s*s*a[j]+3*s*s*t*c[j]+3*s*t*t*d[j]+t*t*t*b[j]);
  }
  return xy;
}

const OBS_PRECISION = 0.15;

// Compare the two tails in travel order at every vertex of either polyline.
// Equal chainage prevents jumping over a circuit that returns to the same runway.
function followsObservedTail(estimate: number[], segment: number, observed: number[]): boolean {
  let a = point(observed, 0), b = a;
  let i = segment + 2, j = 2;
  while (i < estimate.length && j < observed.length) {
    const endA = point(estimate, i), endB = point(observed, j);
    const da = dist(a, endA), db = dist(b, endB);
    if (da <= db) {
      a = endA;
      i += 2;
      if (da === db) { b = endB; j += 2; }
      else b = [b[0]+(endB[0]-b[0])*da/db, b[1]+(endB[1]-b[1])*da/db];
    } else {
      b = endB;
      j += 2;
      a = [a[0]+(endA[0]-a[0])*db/da, a[1]+(endA[1]-a[1])*db/da];
    }
    if (dist(a,b) > OBS_PRECISION) return false;
  }
  // A residual loop cannot match a stationary endpoint.
  let remaining = 0;
  for (; i < estimate.length; i += 2) { const p = point(estimate,i); remaining += dist(a,p); a=p; }
  for (; j < observed.length; j += 2) { const p = point(observed,j); remaining += dist(b,p); b=p; }
  return remaining <= OBS_PRECISION;
}

export function flightSeam(leg: RouteLeg): Seam | undefined {
  const est=leg.estimate, obs=leg.observed;
  if (!est || obs?.extent!=='partial' || !['runway-arc','helipad-curve'].includes(est.method ?? '')) return;
  const a=est.xy, b=obs.xy;
  if (a.length<4 || b.length<4) return;
  const start=point(a,0), target=point(b,0);
  const end=point(a,a.length-2), arrival=point(b,b.length-2);
  const heli=est.method==='helipad-curve';
  // Some pad traces cover the entire flight but start/end on adjacent apron nodes.
  if (heli && dist(start,target)<=2 && dist(end,arrival)<=2)
    return {prefix:[...start,...target],suffix:[...arrival,...end]};
  if (dist(end,arrival)>0.15) return;
  let next=2;
  while (next<b.length && dist(target,point(b,next))<0.1) next+=2;
  if (next>=b.length) return;
  const k=bearing(target,point(b,next));
  let cut=-1, longest=0, runnerUp=0, nearest=Infinity, nearestPosition=-1;
  const matches: number[] = [];
  let chainage=0, matchedAt=-Infinity;
  for (let i=0;i+3<a.length;i+=2) {
    const len=dist(point(a,i),point(a,i+2));
    if (heli) {
      // The straight pad departure precedes the sampled free-flight curves.
      if (len>48) {cut=i+2;break;}
    } else if (len>0) {
      const dx=(a[i+2]-a[i])/len, dy=(a[i+3]-a[i+1])/len;
      const along=(target[0]-a[i])*dx+(target[1]-a[i+1])*dy;
      const u=Math.max(0, Math.min(len,along));
      const gap=Math.hypot(target[0]-a[i]-u*dx,target[1]-a[i+1]-u*dy);
      if (gap<nearest) { nearest=gap; nearestPosition=i+2*u/len; }
      // Trim an already coincident directed segment, even on a short runway.
      if (gap<=OBS_PRECISION && dx*Math.cos(k)+dy*Math.sin(k)>=Math.cos(Math.PI/180)
          && chainage+u-matchedAt>OBS_PRECISION) {
        matches.push(i);
        matchedAt=chainage+u;
      }
      chainage+=len;
      if (len>longest) {runnerUp=longest;longest=len;cut=i;}
      else runnerUp=Math.max(runnerUp,len);
    }
  }
  if (matches.length) {
    const viable = matches.length === 1 ? matches : matches.filter(i=>followsObservedTail(a,i,b));
    if (viable.length !== 1) return;
    return {prefix:a.slice(0,viable[0]+2).concat(target)};
  }
  if (cut<2 || cut+2>=a.length) return;
  const anchor=point(a,cut);
  const radius=est.turnRadiusMeters;
  // Only cut at an identifiable airborne cruise segment, well beyond taxi geometry.
  if (!heli && (!(radius && Number.isFinite(radius) && radius>0) || longest<2*radius)) return;
  const h=heli ? bearing(point(a,cut-2),anchor) : bearing(anchor,point(a,cut+2));
  if (!heli) {
    const forward=(target[0]-anchor[0])*Math.cos(h)+(target[1]-anchor[1])*Math.sin(h);
    // Comparable long segments can be runway pavement. Do not turn back to a tail
    // that starts before the candidate cruise leg in either position or direction.
    if (longest<=2*runnerUp || nearestPosition<cut || forward<=0) return;
  }
  const rest=heli ? helicopter(anchor,h,target,k) : fixedWing(anchor,h,target,k,radius!);
  if (!rest) return;
  return {prefix:a.slice(0,cut+2).concat(rest)};
}
