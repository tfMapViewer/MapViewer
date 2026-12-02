// Benchmark-only output fingerprint. Hashes every ParsedMap field (typed arrays by bytes,
// everything else as canonical JSON, array elements one at a time to bound memory),
// and separately hashes the v4 share payload encoded with fixed metadata.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { encodeMap } from '../shared/mapdata.ts';
import type { ParsedMap } from '../shared/types.ts';

export interface OutputDigest {
  fields: string;
  fieldDigests: Record<string, string>;
  v4: string;
  v4Bytes: number;
  rawSize: number;
  sourceSha256: string;
}

const enc = new TextEncoder();

function hashValue(value: unknown): string {
  const h = sha256.create();
  if (ArrayBuffer.isView(value)) {
    h.update(enc.encode(value.constructor.name + ':' + value.byteLength + ':'));
    h.update(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
  } else if (Array.isArray(value)) {
    h.update(enc.encode('[' + value.length + ']'));
    for (const item of value) h.update(enc.encode(JSON.stringify(item) + '\n'));
  } else {
    h.update(enc.encode(JSON.stringify(value) ?? 'undefined'));
  }
  return bytesToHex(h.digest());
}

export async function outputDigest(map: ParsedMap): Promise<OutputDigest> {
  const fieldDigests: Record<string, string> = {};
  const { terrain, ...rest } = map;
  for (const [key, value] of Object.entries(rest)) fieldDigests[key] = hashValue(value);
  for (const [key, value] of Object.entries(terrain)) fieldDigests['terrain.' + key] = hashValue(value);
  const all = sha256.create();
  for (const key of Object.keys(fieldDigests).sort()) all.update(enc.encode(key + '=' + fieldDigests[key] + '\n'));
  const payload = await encodeMap(map, { sourceName: 'bench.sav' });
  return {
    fields: bytesToHex(all.digest()),
    fieldDigests,
    v4: bytesToHex(sha256(payload)),
    v4Bytes: payload.length,
    rawSize: map.rawSize,
    sourceSha256: map.sourceSha256,
  };
}
