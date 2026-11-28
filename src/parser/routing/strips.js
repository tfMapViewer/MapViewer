import { nodeKey } from '../../shared/network-facts.ts';
import { FREE_MODES as freeModes } from '../../shared/route-data.ts';
export function readRunways(types, { tables, idSlots, U, size, edgeAt }) {
  for (const type of types)
    for (const [start, n] of tables(type, 4)) {
      const strips = [],
        slots = idSlots(type);
      let p = start,
        valid = true;
      for (let slot = 0; slot < n && valid; slot++) {
        if (p + 4 > size) {
          valid = false;
          break;
        }
        const count = U(p);
        p += 4;
        if (count > 2048) {
          valid = false;
          break;
        }
        for (let i = 0; i < count; i++) {
          if (p + 16 > size) {
            valid = false;
            break;
          }
          const role = U(p),
            owner = U(p + 4),
            index = U(p + 8),
            length = U(p + 12);
          p += 16;
          if (role > 1 || index >= 65536 || !length || length > 4096 || p + 8 * length > size) {
            valid = false;
            break;
          }
          const edges = [];
          for (let j = 0; j < length; j++, p += 8) {
            if (!slots.has(slot)) continue;
            const e = edgeAt(U(p), U(p + 4));
            if (!e || !(e.modes & freeModes)) {
              valid = false;
              break;
            }
            edges.push(e);
          }
          if (!valid) break;
          if (!edges.length) continue;
          strips.push({ role, node: nodeKey(owner, index), edges, owner: slots.get(slot) });
        }
      }
      if (valid && strips.length) return strips;
    }
  return [];
}
