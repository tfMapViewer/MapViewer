import type { FacilityRecord, FacilitySlot } from '../shared/types.ts';
import { loadShape, type ParsedShape } from './assets.ts';

interface Part {
  svg: string;
  transform: DOMMatrix;
}

// Convert a model's SVG coordinates to SVG coordinates in the landmark marker frame.
// Saved construction axes may project local height sideways on a tilted site.
export async function headquartersShape(site: FacilityRecord, marker: { x: number; y: number; axes: number[] }): Promise<ParsedShape | null> {
  const pack = await import('./generated/hq-layout.js');
  const known = new Set(Object.values(pack.modules).map(module => module.id));
  const records: FacilitySlot[] = [];
  for (const [slot, path] of site.slots) {
    const key = path.startsWith('base::/') ? path.slice(4) : path.includes('::') ? path : '::/' + path;
    if (known.has(key)) records.push([slot, key]);
  }
  if (!records.length) return null;
  const layout = pack.resolveLayout(records, pack.modules, { models: pack.models });
  const [a, b, c, d, zx = 0, zy = 0] = site.axes;
  const [ma, mb, mc, md] = marker.axes;
  const toMarker = new DOMMatrix([ma, mb, -mc, -md, marker.x, marker.y]).inverse();
  function transform(m: number[]): DOMMatrix {
    const x = (i: number) => a * m[i] + c * m[i + 1] + zx * m[i + 2];
    const y = (i: number) => b * m[i] + d * m[i + 1] + zy * m[i + 2];
    return toMarker.multiply(new DOMMatrix([x(0), y(0), -x(4), -y(4), site.x + x(12), site.y + y(12)]));
  }
  const ids = new Map(records);
  const ground: (Part & { priority: number })[] = [];
  for (const slot of layout.slots) {
    const path = ids.get(slot.id)!;
    for (const patch of pack.ground[path] || []) {
      ground.push({ ...patch, transform: transform(slot.install).multiply(new DOMMatrix(patch.matrix)) });
    }
  }
  ground.sort((left, right) => left.priority - right.priority);
  const parts: Part[] = [...ground];
  for (const index of layout.drawOrder) {
    const [model, local] = layout.objects[index];
    parts.push({ svg: pack.models[model].svg, transform: transform(local) });
  }
  const shapes = await Promise.all(parts.map(p => loadShape('/assets/headquarters/' + p.svg)));
  const layers: ParsedShape['layers'] = [];
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const [index, part] of parts.entries()) {
    const shape = shapes[index];
    if (!shape) continue;
    const { bounds: [l, t, r, b] } = shape;
    for (const x of [l, r]) for (const y of [t, b]) {
      const pt = part.transform.transformPoint({ x, y });
      left = Math.min(left, pt.x);
      right = Math.max(right, pt.x);
      top = Math.min(top, pt.y);
      bottom = Math.max(bottom, pt.y);
    }
    for (const layer of shape.layers) {
      const path = new Path2D();
      path.addPath(layer.path, part.transform);
      layers.push({ ...layer, path, width: layer.width * Math.hypot(part.transform.a, part.transform.b) });
    }
  }
  if (!layers.length) return null;
  return { layers, bounds: [left, top, right, bottom], radius: Math.hypot(Math.max(-left, right), Math.max(-top, bottom)) };
}
