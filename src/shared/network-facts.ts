// Lane stream, v1. Ordinal is collection order. Integers are unsigned LEB128;
// physical scalars are little-endian IEEE float32, exactly as in the save.
import { PayloadError } from './map-compression.ts';
import type { RouteStop } from './types.ts';

export type FactStop = RouteStop & { alternatives?: [number, number][] };
export interface LineFact {
  id: number;
  name: string;
  modes: number;
  color: string;
  stops: FactStop[];
}
// References are scoped to the map's source hash. Node IDs use entity*65536+index;
// directed edge IDs use ±(entity*65536+index+1). Group and terminal arrays are ordered.
export interface NetworkFacts {
  v: 1;
  lanes: string;
  labels: ([number, string] | [number, string, number, number])[];
  groups: [number, number[]][];
  terminals: [number, number[]][];
  positions: [number, number, number][];
  streets: number[];
  signals: [number, number, number][];
  // Facility, arrival/departure role, gate node, ordered forward edge keys.
  strips: [number, number, number, number[]][];
  lines: LineFact[];
  // Inline curves are vehicle movement through free space: kind, length, direction, parameters.
  // Line ID, destination stop index, free-space path flag, ordered traversal.
  journeys: [number, number, boolean, (number | number[])[]][];
}
export const shapeWords = [4, 5, 8, 9];
export const nodeKey = (entity: number, index: number): number => entity * 65536 + index;
export const edgeKey = (entity: number, index: number): number => entity * 65536 + index + 1;
export interface Lane {
  entity: number;
  index: number;
  from: number;
  to: number;
  modes: number;
  len: number;
  limit: number;
  curve: number;
  opposite: number;
  kind: number;
  forwardOnly: boolean;
  shape: number[];
}
export function shapePoint(kind: number, shape: number[], t: number): [number, number] {
  const [x, y, X, Y, a, b, c, d, offset] = shape;
  if (!kind) return [x + t * (X - x), y + t * (Y - y)];
  if (kind === 1) return [x + X * Math.cos(Y + t * a), y + X * Math.sin(Y + t * a)];
  const s = 1 - t,
    blend = t * t * (3 - 2 * t);
  let px = x + blend * (X - x) + s * s * t * a - s * t * t * c,
    py = y + blend * (Y - y) + s * s * t * b - s * t * t * d;
  if (kind === 3) {
    const vx = 6 * s * t * (X - x) + s * (1 - 3 * t) * a + t * (3 * t - 2) * c;
    const vy = 6 * s * t * (Y - y) + s * (1 - 3 * t) * b + t * (3 * t - 2) * d;
    const distance = offset / (Math.hypot(vx, vy) || 1);
    px -= vy * distance;
    py += vx * distance;
  }
  return [px, py];
}
const invalid = (): never => {
  throw new PayloadError('地图路网数据损坏');
};
// Transpose small blocks so gzip can reuse repeated node IDs, speed limits and
// float exponent bytes. The block order also preserves adjacency tie-breaking.
const BLOCK = 256;
const owner = (key: number) => Math.floor(key / 65536);
const local = (key: number) => key % 65536;
const integerFields: ((e: Lane) => number)[] = [
  (e) => e.entity,
  (e) => e.index,
  (e) => owner(e.from),
  (e) => local(e.from),
  (e) => owner(e.to),
  (e) => local(e.to),
  (e) => e.modes,
  (e) => e.opposite + 1,
  (e) => 2 * e.kind + Number(e.forwardOnly),
];
export class LaneWriter {
  private bytes = new Uint8Array(65536);
  private end = 0;
  private block: Lane[] = [];
  private uint(v: number) {
    if (!Number.isSafeInteger(v) || v < 0) invalid();
    while (v >= 128) {
      this.bytes[this.end++] = (v % 128) + 128;
      v = Math.floor(v / 128);
    }
    this.bytes[this.end++] = v;
  }
  private flush() {
    const rows = this.block;
    if (!rows.length) return;
    if (this.end + 128 * rows.length > this.bytes.length) {
      const grow = new Uint8Array(this.bytes.length * 2);
      grow.set(this.bytes);
      this.bytes = grow;
    }
    this.uint(rows.length);
    for (const field of integerFields) {
      let prev = 0;
      for (const row of rows) {
        const value = field(row),
          diff = value - prev;
        this.uint(diff >= 0 ? diff * 2 : -diff * 2 - 1);
        prev = value;
      }
    }
    const floats = new DataView(new ArrayBuffer(rows.length * 4));
    for (let col = -3; col < 9; col++) {
      let n = 0;
      for (const row of rows) {
        if (col >= row.shape.length) continue;
        const value = col >= 0 ? row.shape[col] : col === -3 ? row.len : col === -2 ? row.limit : row.curve;
        floats.setFloat32(4 * n++, value, true);
      }
      for (let plane = 0; plane < 4; plane++)
        for (let i = 0; i < n; i++) this.bytes[this.end++] = floats.getUint8(i * 4 + plane);
    }
    rows.length = 0;
  }
  write(e: Lane) {
    this.block.push(e);
    if (this.block.length === BLOCK) this.flush();
  }
  finish(): string {
    this.flush();
    const parts: string[] = [];
    for (let i = 0; i < this.end; i += 24576)
      parts.push(btoa(String.fromCharCode(...this.bytes.subarray(i, Math.min(i + 24576, this.end)))));
    return parts.join('');
  }
}
function unpackBase64(text: string) {
  if (typeof text !== 'string' || text.length % 4) invalid();
  const len = (text.length * 3) / 4 - (text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0);
  const bytes = new Uint8Array(len);
  let at = 0;
  try {
    for (let i = 0; i < text.length; i += 32768) {
      const s = atob(text.slice(i, i + 32768));
      for (let j = 0; j < s.length; j++) bytes[at++] = s.charCodeAt(j);
    }
  } catch {
    return invalid();
  }
  if (at !== len) invalid();
  return bytes;
}
const INCOMPLETE_BLOCK = Symbol('Incomplete lane block');
const laneBounds = [0xffffffff, 65535, 0xffffffff, 65535, 0xffffffff, 65535, 0xffffffff, 65536, 7];

class LaneBlockReader {
  private cols = laneBounds.map(() => new Uint32Array(BLOCK));
  private values = Array.from({ length: 12 }, () => new Float32Array(BLOCK));
  private temp = new DataView(new ArrayBuffer(4 * BLOCK));

  read(bytes: Uint8Array, offset: number) {
    let at = offset;
    const uint = () => {
      let v = 0, place = 1;
      while (place <= 2 ** 35) {
        if (at === bytes.length) throw INCOMPLETE_BLOCK;
        const b = bytes[at++];
        v += (b & 127) * place;
        if (b < 128) return v;
        place *= 128;
      }
      return invalid();
    };
    const { cols, values, temp } = this;
    const count = uint();
    if (!count || count > BLOCK) invalid();
    for (let col = 0; col < cols.length; col++) {
      let value = 0;
      for (let i = 0; i < count; i++) {
        const delta = uint();
        value += delta % 2 ? -(delta + 1) / 2 : delta / 2;
        if (value < 0 || value > laneBounds[col]) invalid();
        cols[col][i] = value;
      }
    }
    for (let c = 0; c < 12; c++) {
      let n = 0;
      for (let i = 0; i < count; i++) if (c < 3 + shapeWords[cols[8][i] >> 1]) n++;
      if (at + 4 * n > bytes.length) throw INCOMPLETE_BLOCK;
      for (let j = 0; j < 4; j++) for (let i = 0; i < n; i++) temp.setUint8(4 * i + j, bytes[at++]);
      let k = 0;
      for (let i = 0; i < count; i++)
        if (c < 3 + shapeWords[cols[8][i] >> 1]) values[c][i] = temp.getFloat32(4 * k++, true);
    }
    for (let i = 0; i < count; i++) {
      if (!Number.isFinite(values[0][i]) || values[0][i] < 0) invalid();
      const words = shapeWords[cols[8][i] >> 1];
      for (let j = 0; j < words; j++) if (!Number.isFinite(values[3 + j][i])) invalid();
    }
    return { count, end: at };
  }

  key(i: number) {
    return edgeKey(this.cols[0][i], this.cols[1][i]);
  }

  lane(i: number): Lane {
    const { cols, values } = this;
    const kind = cols[8][i] >> 1;
    return {
      entity: cols[0][i],
      index: cols[1][i],
      from: cols[2][i] * 65536 + cols[3][i],
      to: cols[4][i] * 65536 + cols[5][i],
      modes: cols[6][i],
      opposite: cols[7][i] - 1,
      kind,
      forwardOnly: !!(cols[8][i] & 1),
      len: values[0][i],
      limit: values[1][i],
      curve: values[2][i],
      shape: Array.from({ length: shapeWords[kind] }, (_, j) => values[3 + j][i]),
    };
  }
}

export function* readLanes(encoded: string): Generator<Lane> {
  const bytes = unpackBase64(encoded), reader = new LaneBlockReader();
  try {
    for (let at = 0; at < bytes.length;) {
      const { count, end } = reader.read(bytes, at);
      at = end;
      for (let i = 0; i < count; i++) yield reader.lane(i);
    }
  } catch (error) {
    if (error === INCOMPLETE_BLOCK) invalid();
    throw error;
  }
}

const uint = (n: unknown, max = 0xffffffff): boolean =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= max;
const node = (n: unknown) => uint(n, 2 ** 48 - 1);
const key = (n: unknown) => typeof n === 'number' && n !== 0 && uint(Math.abs(n), 2 ** 48);
const ids = (list: unknown, valid: (n: unknown) => boolean) => Array.isArray(list) && list.every(valid);

export const NETWORK_FACT_TABLES = ['labels', 'groups', 'terminals', 'positions', 'streets', 'signals', 'strips', 'lines', 'journeys'] as const;

// Retain only the keys and stop counts needed for references between tables.
// The metadata reader may encounter the tables in any order.
export function networkFactsValidator(verifyEdges: boolean) {
  const lines = new Map<number, number>();
  const pendingStops = new Map<number, number>();
  const keys = verifyEdges ? new Set<number>() : undefined;
  const pendingKeys = new Set<number>();
  let lanesReady = false;
  function checkKey(k: number) {
    if (!keys) return;
    if (!lanesReady) pendingKeys.add(k);
    else if (!keys.has(k)) invalid();
  }
  const blocks = verifyEdges ? new LaneBlockReader() : undefined;
  let tail = new Uint8Array(0);
  function laneBytes(bytes: Uint8Array) {
    if (!keys || !blocks) return;
    const input = tail.length ? new Uint8Array(tail.length + bytes.length) : bytes;
    if (tail.length) {
      input.set(tail);
      input.set(bytes, tail.length);
    }
    let at = 0;
    try {
      while (at < input.length) {
        const { count, end } = blocks.read(input, at);
        for (let i = 0; i < count; i++) {
          const k = blocks.key(i);
          if (keys.has(k)) invalid();
          keys.add(k);
        }
        at = end;
      }
    } catch (error) {
      if (error !== INCOMPLETE_BLOCK) throw error;
    }
    tail = input.slice(at);
  }
  function endLanes() {
    if (tail.length) invalid();
    lanesReady = true;
    for (const k of pendingKeys) checkKey(k);
    pendingKeys.clear();
  }
  return {
    lanes(encoded: unknown) {
      if (typeof encoded !== 'string' || encoded.length % 4) invalid();
      if (keys) laneBytes(unpackBase64(encoded as string));
      endLanes();
    },
    laneBytes,
    endLanes,
    row(table: typeof NETWORK_FACT_TABLES[number], value: unknown) {
      if (table === 'lines') {
        const l = value as LineFact;
        if (
          !l ||
          !uint(l.id) ||
          lines.has(l.id) ||
          typeof l.name !== 'string' ||
          !/^#[0-9a-f]{6}$/i.test(l.color) ||
          !uint(l.modes) ||
          !Array.isArray(l.stops)
        )
          invalid();
        for (const s of l.stops) {
          if (!s || !uint(s.id) || typeof s.name !== 'string' || !uint(s.station) || !uint(s.terminal)) invalid();
          if ((s.x !== undefined || s.y !== undefined) && !(Number.isFinite(s.x) && Number.isFinite(s.y)))
            invalid();
          if (
            s.platform !== undefined &&
            (!Array.isArray(s.platform) || s.platform.length !== 2 || !s.platform.every(Number.isFinite))
          )
            invalid();
          if (
            s.alternatives !== undefined &&
            (!Array.isArray(s.alternatives) ||
              !s.alternatives.every((a) => Array.isArray(a) && a.length === 2 && a.every((n) => uint(n))))
          )
            invalid();
          if (
            s.waypoints !== undefined &&
            (!Array.isArray(s.waypoints) ||
              !s.waypoints.every(
                (w) =>
                  w &&
                  (w.entity !== undefined
                    ? uint(w.entity) && uint(w.edge) && Number.isFinite(w.param)
                    : Number.isFinite(w.x) && Number.isFinite(w.y))
              ))
          )
            invalid();
        }
        lines.set(l.id, l.stops.length);
        return;
      }
      // Each table below supplies its own row shape and field constraints.
      switch (table) {
        case 'labels': {
          const r = value as NetworkFacts['labels'][number];
          if (
            !Array.isArray(r) ||
            ![2, 4].includes(r.length) ||
            !uint(r[0]) ||
            typeof r[1] !== 'string' ||
            !r.slice(2).every(Number.isFinite)
          )
            invalid();
          break;
        }
        case 'groups':
        case 'terminals': {
          const r = value as NetworkFacts['groups'][number];
          if (!Array.isArray(r) || r.length !== 2 || !uint(r[0]) || !ids(r[1], (n) => (table === 'groups' ? uint(n) : node(n)))) invalid();
          break;
        }
        case 'positions': {
          const r = value as NetworkFacts['positions'][number];
          if (
            !Array.isArray(r) ||
            r.length !== 3 ||
            !node(r[0]) ||
            !Number.isFinite(r[1]) ||
            !Number.isFinite(r[2])
          )
            invalid();
          break;
        }
        case 'streets':
          if (!uint(value)) invalid();
          break;
        case 'signals': {
          const r = value as NetworkFacts['signals'][number];
          if (!Array.isArray(r) || r.length !== 3 || !key(r[0]) || r[0] < 0 || !uint(r[1], 1) || !uint(r[2], 2))
            invalid();
          break;
        }
        case 'strips': {
          const r = value as NetworkFacts['strips'][number];
          if (
            !Array.isArray(r) ||
            r.length !== 4 ||
            !uint(r[0]) ||
            !uint(r[1], 1) ||
            !node(r[2]) ||
            !ids(r[3], (k) => key(k) && Number(k) > 0)
          )
            invalid();
          for (const k of r[3]) checkKey(k as number);
          break;
        }
        case 'journeys': {
          const r = value as NetworkFacts['journeys'][number];
          if (
            !Array.isArray(r) ||
            r.length !== 4 ||
            !uint(r[0]) ||
            !uint(r[1]) ||
            typeof r[2] !== 'boolean' ||
            !Array.isArray(r[3])
          )
            invalid();
          const count = lines.get(r[0]);
          if (count === undefined) pendingStops.set(r[0], Math.max(pendingStops.get(r[0]) ?? -1, r[1]));
          else if (r[1] >= count) invalid();
          for (const s of r[3]) {
            if (typeof s === 'number') {
              if (!key(s)) invalid();
              checkKey(Math.abs(s));
            } else if (
              !Array.isArray(s) ||
              !uint(s[0], 3) ||
              s.length !== 3 + shapeWords[s[0]] ||
              !uint(s[2], 1) ||
              s[1] < 0 ||
              !s.every(Number.isFinite)
            )
              invalid();
          }
          break;
        }
      }
    },
    finish() {
      if (!lanesReady) invalid();
      for (const [id, stop] of pendingStops) {
        const count = lines.get(id);
        if (count === undefined || stop >= count) invalid();
      }
    },
  };
}

export function checkNetworkFacts(f: NetworkFacts, verifyEdges = false): void {
  if (!f || f.v !== 1) invalid();
  const validator = networkFactsValidator(verifyEdges);
  validator.lanes(f.lanes);
  for (const table of NETWORK_FACT_TABLES) {
    if (!Array.isArray(f[table])) invalid();
    for (const row of f[table]) validator.row(table, row);
  }
  validator.finish();
}
