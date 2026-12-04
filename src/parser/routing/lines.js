import { collectNetwork } from './network-capture.js';
// Component arrays have a free-slot vector followed by an allocated row count.
// Verify the allocation against live entities before following any row references.
export function collectLineFacts({ streetPairs, version, railSignals, counts, ents, names, size, hits, positions, U, F, B, centers, onStationCatchments }) {
  const waypointBytes = version === 568 ? 16 : 20;
  const stopTail = version === 568 ? 15 : 19;
  const colorType = names.type + 1;
  const ids = [];
  for (let id = 0; id < ents.n; id++) {
    if (!ents.live(id) || ents.get(id, colorType) === undefined || ents.get(id, names.type) === undefined) continue;
    const types = ents.types(id);
    if (types.includes(10) && types.includes(colorType + 1) && types.length >= 6) ids.push(id);
  }

  const components = new Map();
  function idSlots(type) {
    if (components.has(type)) return components.get(type);
    const slots = new Map();
    for (let id = 0; id < ents.n; id++) {
      const slot = ents.get(id, type);
      if (slot !== undefined && ents.live(id)) slots.set(slot & 0x3fffffff, id);
    }
    components.set(type, slots);
    return slots;
  }
  function* tables(type, minBytes) {
    const slots = idSlots(type);
    if (!slots.size) return;
    let maxSlot = -1;
    for (const slot of slots.keys()) maxSlot = Math.max(maxSlot, slot);
    for (const p of (positions ? positions(type) : hits(type & 255))) {
      if (U(p) !== type) continue;
      const free = U(p + 4), n = slots.size + free, count = p + 8 + 4 * free;
      if (maxSlot >= n || count + 4 + minBytes * n > size) continue;
      // Reject false headers locally before seeking to a distant row count.
      // Every free slot must be absent from the live entities for this type.
      let plausible = true;
      for (let j = 0; j < Math.min(8, free); j++) {
        const slot = U(p + 8 + 4*j);
        if (slot >= n || slots.has(slot) || (j && slot === U(p + 4 + 4*j))) { plausible = false; break; }
      }
      if (!plausible || U(count) !== n) continue;
      const unused = new Set();
      for (let j = 0; j < free; j++) {
        const slot = U(p + 8 + 4 * j);
        if (slot >= n || slots.has(slot) || unused.has(slot)) break;
        unused.add(slot);
      }
      if (unused.size === free) yield [count + 4, n];
    }
  }
  function collect(lines, lineType) {
    return collectNetwork(lines, {centers, streetPairs, version, railSignals, counts, lineType, tables, idSlots, ents, names, size, U, F, B, onStationCatchments});
  }
  if (!ids.length) return collect([], undefined);
  let colors;
  for (const [start, n] of tables(colorType, 12)) {
    const channels = Array.from({length: n * 3}, (_, j) => F(start + 4 * j));
    if (!channels.every(v => v >= 0 && v <= 1)) continue;
    colors = channels;
    break;
  }
  if (!colors) return null;
  // The line component is the remaining exclusive component carried by all lines.
  const types = ents.types(ids[0]).filter(t => ![10, names.type, colorType, colorType + 1].includes(t));
  for (const type of types) {
    const slots = idSlots(type);
    if (!ids.every(id => ents.get(id, type) !== undefined) || ![...slots.values()].every(id =>
      ents.get(id, names.type) !== undefined && ents.get(id, colorType) !== undefined)) continue;
    for (const [start, n] of tables(type, 13)) {
      let p = start;
      const lines = [];
      for (let i = 0; i < n; i++) {
        const id = slots.get(i), count = U(p), stops = [];
        p += 4;
        if (count > (size - p) / 47) break;
        for (let j = 0; j < count; j++) {
          const group = U(p), afterTerminals = p + 16 + 8 * U(p + 12);
          const waypointCount = U(afterTerminals + 4);
          const config = afterTerminals + 8 + waypointBytes * waypointCount;
          if (config + 8 > size || (id !== undefined && (!ents.live(group) || ents.get(group, names.type) === undefined))) break;
          const load = U(config), fractions = config + 4 + load;
          if (fractions + 4 > size) break;
          const end = fractions + stopTail + U(fractions) * 4;
          if (end > size) break;
          const stop = {id: group, name: names.of(group) || '', station: U(p + 4), terminal: U(p + 8)};
          const alternatives = U(p + 12);
          if (id !== undefined && alternatives) {
            stop.alternatives = Array.from({length: alternatives}, (_, k) =>
              [U(p + 16 + 8 * k), U(p + 20 + 8 * k)]);
          }
          if (id !== undefined && waypointCount) {
            stop.waypoints = [];
            for (let k = 0; k < waypointCount; k++) {
              const w = afterTerminals + 8 + k * waypointBytes;
              stop.waypoints.push(U(w) === 0 ? {entity: U(w+4), edge: U(w+8), param: F(w+12)}
                : {x: F(w+4), y: F(w+8)});
            }
          }
          stops.push(stop);
          p = end;
        }
        if (stops.length !== count || p + 9 > size || B(p + 4) > 1 || !Number.isFinite(F(p + 5))) break;
        if (id !== undefined) {
          const index = (ents.get(id, colorType) & 0x3fffffff) * 3;
          const color = '#' + colors.slice(index, index + 3).map(v => Math.round(255 * v).toString(16).padStart(2, '0')).join('');
          lines.push({id, name: names.of(id) || '', color, modes: U(p), stops});
        }
        p += 9;
        if (i === n - 1 && lines.length === slots.size) {
          return collect(lines, type);
        }
      }
    }
  }
  return null;
}
