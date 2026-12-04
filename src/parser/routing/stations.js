const invalidCandidate = Symbol('invalid component table');
// Component IDs depend on the save layout. Only accept a layout after validating
// its group vectors, station records, network references and live line stops.
export function readStations(lines, context) {
  const stops = lines.flatMap(line => line.stops);

  const {names, ents, counts, tables, idSlots, U, size} = context;
  function sharedTypes(ids, preferred) {
    if (!ids.length) return counts.has(preferred) ? [preferred] : [];
    const types = ents.types(ids[0]).filter(type => ids.every(id => ents.get(id,type) !== undefined));
    return types.sort((a,b) => Number(b===preferred) - Number(a===preferred) || counts.get(a)-counts.get(b));
  }
  const ids = [...new Set(stops.map(stop => stop.id))];
  if (ids.some(id => id >= ents.n || !ents.live(id))) return;
  for (const groupType of sharedTypes(ids, names.type + 19)) {
    const bySlot = idSlots(groupType);
    for (const [start, n] of tables(groupType, 4)) {
      const groups = new Map();
      let p = start;
      let i=0;
      for (; i<n && p+4<=size; i++) {
        const count = U(p);
        p += 4;
        if (count>65536 || p+4*count>size) break;
        if (bySlot.has(i)) {
          const members = Array.from({length:count}, (_,j) => U(p+4*j));
          if (members.some(id => id>=ents.n || !ents.live(id))) break;
          groups.set(bySlot.get(i), members);
        }
        p += 4*count;
      }
      if (i!==n || groups.size!==bySlot.size || !ids.every(id=>groups.has(id))) continue;
      const members = [...new Set([...groups.values()].flat())];
      if (!members.length) continue;
      for (const stationType of sharedTypes(members,groupType-3)) {
        const result = readTerminals(stationType,context);
        if (result && (!stops.length || stops.some(s => result.terminals.get(groups.get(s.id)?.[s.station])?.[s.terminal] !== undefined)))
          return {groups, terminals: result.terminals, catchments: result.catchments};
      }
    }
  }
}

function readTerminals(stationType, {tables,idSlots,ents,U,F,B,size,version}) {
  const networkType = 3;
  const nodeKey = (entity,index) => entity * 65536 + index;
  const stationsBySlot = idSlots(stationType);
  const terminals = new Map();
  const catchments = new Map();
  for (const [start, n] of tables(stationType, 17)) {
    let p = start;
    function vector(stride) {
      if (p + 4 > size) throw invalidCandidate;
      p += 4 + stride * U(p);
      if (p > size) throw invalidCandidate;
    }
    try {
      for (let i = 0; i < n; i++) {
        const count = U(p), nodes = []; p += 4;
        if (count > 65536) throw invalidCandidate;
        for (let j = 0; j < count; j++) {
          const entity = U(p), index = U(p + 4);
          if (index >= 65536 || (stationsBySlot.has(i) && ents.get(entity, networkType) === undefined)) throw invalidCandidate;
          nodes.push(nodeKey(entity, index)); p += 8;
          vector(8); vector(8); vector(8);
          p += version === 568 ? 4 : 8;
          if (B(p) > 1) throw invalidCandidate;
          p += (version === 568 ? 3 : 5) + 4 * B(p);
          const speeds = U(p); p += 4;
          if (speeds > 4096) throw invalidCandidate;
          for (let k = 0; k < speeds; k++) {
            p += 8;
            // Cargo type set, with included and excluded counted strings.
            for (let list = 0; list < 2; list++) {
              const strings = U(p); p += 4;
              if (strings > 4096) throw invalidCandidate;
              for (let s = 0; s < strings; s++) vector(1);
            }
            p += 8;
          }
          p += version === 568 ? 4 : 8;
        }
        if (stationsBySlot.has(i)) terminals.set(stationsBySlot.get(i), nodes);
        if (B(p) > 1) throw invalidCandidate;
        p += 1 + 4 * B(p); // optional station tag
        vector(8); p += 4; // shared pool edges and capacity
        // catchment circles: vec<{ vec3 pos; float radius }> (16 bytes each)
        if (p + 4 > size) throw invalidCandidate;
        const circleCount = U(p); p += 4;
        if (circleCount > 4096 || p + 16 * circleCount > size) throw invalidCandidate;
        if (F && stationsBySlot.has(i) && circleCount > 0) {
          const circles = [];
          for (let c = 0; c < circleCount; c++) {
            const cx = F(p + 16 * c), cy = F(p + 16 * c + 4), cr = F(p + 16 * c + 12);
            if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cr)) continue;
            if (cr > 0 && cr <= 5000) {
              circles.push([Math.round(cx * 10) / 10, Math.round(cy * 10) / 10, Math.round(cr * 10) / 10]);
            }
          }
          if (circles.length) catchments.set(stationsBySlot.get(i), circles);
        }
        p += 16 * circleCount;
      }
      break;
    } catch (error) {
      if (error !== invalidCandidate) throw error;
      terminals.clear();
      catchments.clear();
    }
  }
  if (terminals.size === stationsBySlot.size) return { terminals, catchments };
}
