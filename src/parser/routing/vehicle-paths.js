import { FREE_MODES, LAND_MODES as landTransportModes } from '../../shared/route-data.ts';

const invalidCandidate = Symbol('invalid component table');

// Read the path a vehicle was following when the game saved. Its stopIndex is
// the destination. A saved path can begin mid-journey or extend past a platform.
export function vehiclePaths(lines, { version, rows, idSlots, ents, counts, lineType, edgeAt, size, U, F, B, shapeBytes }) {
  const byId = new Map(lines.map(line => [line.id, line]));
  // A vehicle assignment component is exclusive to vehicles. Component zero
  // and the line entity's own components cannot hold this table.
  const excluded = new Set([0, 10, ...ents.types(lines[0].id)]);
  const types = [...counts.keys()].filter(type => !excluded.has(type));
  types.sort((a,b) => Math.abs(a-lineType)-Math.abs(b-lineType) || a-b);
  let assigned = new Map();
  for (const type of types) {
    assigned = readAssignments(type, type === lineType-1);
    if (assigned.size) break;
  }

  function readAssignments(vehicleType, legacyFallback) {
    const vehicles = idSlots(vehicleType), assigned = new Map();
    for (const [start, n] of rows(vehicleType, 48)) {
      // Rows persist after a slot is freed. Read every row boundary, even when a
      // vehicle is in a depot or no longer assigned. Cargo histories are skipped.
      let p = start;
      function vector(stride) {
        const count = U(p);
        p += 4 + count * stride;
        if (p > size) throw invalidCandidate;
        return count;
      }
      try {
        for (let slot = 0; slot < n; slot++) {
          const owner = vehicles.get(slot), parts = U(p + 4);
          p += 8;
          if (parts > (size - p) / 41) throw invalidCandidate;
          for (let j = 0; j < parts; j++) {
            p += 5; vector(8); // model, reversed, compartment load configs
            p += 20; vector(1); p += 8; // colour, purchase time, auto-load flags, maintenance
          }
          const groups = U(p);
          if (groups > parts) throw invalidCandidate;
          let total = 0;
          for (let j = 0; j < groups; j++) total += U(p + 4 + j * 4);
          if (total !== parts) throw invalidCandidate;
          vector(4);
          const names = U(p); p += 4;
          if (names > groups) throw invalidCandidate;
          for (let j = 0; j < names; j++) { vector(1); vector(1); } // scoped multiple-unit resources
          p += 4; vector(4); vector(4); vector(4); // modes, capacity vectors, loading speeds
          const state = U(p + 1);
          if (state > 3 || B(p) > 1 || B(p + 5) > 1 || B(p + 10) > 1) throw invalidCandidate;
          p += 11;
          const line = byId.get(U(p)), dest = U(p + 4);
          if (owner !== undefined && line && dest < line.stops.length && (state === 1 || state === 2)) {
            assigned.set(owner, {line, dest});
          }
          p += 17; vector(8); p += 8; vector(4); // terminal, departures, last departure, section times
          const stops = U(p); p += 4;
          if (stops > (size - p) / 4) throw invalidCandidate;
          for (let j = 0; j < stops; j++) vector(4);
          p += 16; vector(4); vector(4); vector(16); // load state, timers and per-cargo modifiers
          p += 43; vector(28); p += 4; vector(4); // pending income, closest town, visited stops
        }
        break;
      } catch (error) {
        if (error !== invalidCandidate) throw error;
        assigned.clear();
      }
      // Earlier layouts with a fully assigned dense pool have two independently
      // counted stop vectors around each assignment.
      if (!legacyFallback || version >= 604) continue;
      if (n !== vehicles.size) continue;
      let slot = 0, previous = start;
      for (let p = start; p + 21 < size && p - previous < 262144 && slot < n; p++) {
        const line = byId.get(U(p));
        if (!line) continue;
        const k = line.stops.length, dest = U(p + 4);
        if (dest >= k || U(p + 17) !== k || U(p + 29 + 8*k) !== k ||
            B(p + 16) > 1 || B(p - 1) > 1 || B(p - 6) > 1) continue;
        assigned.set(vehicles.get(slot++), {line, dest});
        previous = p;
        p += 32 + 12*k;
      }
      if (slot === n) break;
      assigned.clear();
    }
    return assigned;
  }
  if (!assigned.size) return [];
  const result = [];
  function readPath(p, keep) {
    const n = U(p), edges = [];
    if (p + 16 + 9*n > size) throw invalidCandidate;
    if (!keep) return [edges, p + 16 + 9 * n];
    p += 4;
    for (let j = 0; j < n; j++, p += 9) {
      const e = edgeAt(U(p), U(p + 4)), dir = B(p + 8);
      if (dir > 1) throw invalidCandidate;
      edges.push(!e ? null : dir ? e : {...e, from: e.to, to: e.from, reverse: true});
    }
    return [edges, p + 12];
  }
  function sameGeometry(a, b) {
    if (!a || !b || a.kind !== b.kind || a.reverse !== b.reverse) return false;
    for (let i = 0; i < shapeBytes[a.kind]; i += 4) {
      if (U(a.pos + i) !== U(b.pos + i)) return false;
    }
    return true;
  }
  function optional(p, bytes) {
    if (p >= size || B(p) > 1) throw invalidCandidate;
    return p + 1 + B(p)*bytes;
  }
  for (const freeSpace of [false, true]) {
    // Land vehicles carry MovePath. Ships and aircraft carry MovePathAircraft,
    // with two network paths either side of a free-space geometry vector.
    // Numbering varies even among saves with the same version. A path component
    // must belong to at least one assigned vehicle of the relevant transport class.
    const coverage = new Map();
    for (const [id,{line}] of assigned) {
      if (line.modes && !(line.modes & (freeSpace ? FREE_MODES : landTransportModes))) continue;
      for (const type of ents.types(id)) {
        if (type !== 0 && type !== 10) coverage.set(type,(coverage.get(type)||0)+1);
      }
    }
    const candidates = [...coverage.keys()].sort((a,b) =>
      Number(b===lineType+1)-Number(a===lineType+1) || coverage.get(b)-coverage.get(a) || a-b);
    for (const type of candidates) {
      const owners = idSlots(type);
      if (!owners.size) continue;
      const matches = [];
      for (const [start, n] of rows(type, 36)) {
        let p = start;
        try {
          for (let i = 0; i < n; i++) {
            const assignment = assigned.get(owners.get(i));
            let [edges, q] = readPath(p, assignment);
            if (freeSpace) {
              const count = U(q), middle = []; q += 4;
              if (count > (size - q)/45) throw invalidCandidate;
              for (let j = 0; j < count; j++) {
                const kind = U(q), pos = q + 4, tail = pos + shapeBytes[kind];
                if (kind > 3 || B(tail + 24) > 1) throw invalidCandidate;
                if (assignment) middle.push({kind, pos, len: F(tail + 16), reverse: !B(tail + 24)});
                q = tail + 25;
              }
              const [arrival, end] = readPath(q, assignment);
              // The free-flight vector can repeat the runway edge at the end
              // of taxiing. Keep its network identity and traverse the curve once.
              const first = sameGeometry(edges.at(-1), middle[0]) ? 1 : 0;
              const endMiddle = sameGeometry(middle.at(-1), arrival[0]) ? middle.length - 1 : middle.length;
              edges = edges.concat(middle.slice(first, endMiddle), arrival);
              q = optional(end + 12, 12);
              q = optional(q + 12, 4);
              q = optional(q + 90, 60);
              q = optional(q + 13, 36);
              q = optional(q, 36);
              q = optional(q + 29, 36);
              const dyn = B(q); q = optional(q, 29);
              if (dyn) q = optional(q, 36);
              p = q;
            } else p = optional(q + 54, 37) + 16;
            if (p > size) throw invalidCandidate;
            if (assignment && edges.length && edges.every(e => e && Number.isFinite(e.len) && e.len >= 0)) {
              matches.push({...assignment, edges, freeSpace});
            }
          }
          break;
        } catch (error) {
          if (error !== invalidCandidate) throw error;
          matches.length = 0;
        }
      }
      if (matches.length) { result.push(...matches); break; }
    }
  }
  return result;
}
