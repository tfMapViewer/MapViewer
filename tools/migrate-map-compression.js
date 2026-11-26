// Offline migration: node tools/migrate-map-compression.js DATA_DIR
// Stop the writer first. Only payload files and maps.bytes change.
import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync, gunzipSync } from 'node:zlib';
import { PAYLOAD_FORMAT, packMapBytes, unpackMapBytes } from '../dist/node/shared/map-compression.js';
import { decodeMap } from '../dist/node/shared/mapdata.js';

if (!process.argv[2]) throw new Error('Usage: node tools/migrate-map-compression.js DATA_DIR');
const root = resolve(process.argv[2]);
await stat(join(root, 'app.db'));
const db = new DatabaseSync(join(root, 'app.db'));
let stage, backup;
try {
  const maps = db.prepare('SELECT id, bytes FROM maps ORDER BY id').all();
  const update = db.prepare('UPDATE maps SET bytes = ? WHERE id = ?');
  const pending = [];
  for (const { id, bytes } of maps) {
    if (!/^[a-zA-Z0-9]{10}$/.test(id)) throw new Error('Invalid map id');
    const name = id + '.tf3map', path = join(root, 'maps', name);
    const src = await readFile(path);
    const raw = gunzipSync(src, { maxOutputLength: 256 * 1024 * 1024 });
    if (raw.readUInt32LE(4) === PAYLOAD_FORMAT) {
      await decodeMap(raw);
      if (bytes !== src.length) pending.push({ id, size: src.length });
      continue;
    }
    const encoded = gzipSync(packMapBytes(raw));
    const checked = gunzipSync(encoded);
    assert.ok(raw.equals(unpackMapBytes(checked)), 'Lossless verification failed: ' + id);
    await decodeMap(checked);
    stage ??= await mkdtemp(join(root, '.migrate-'));
    await writeFile(join(stage, name), encoded);
    pending.push({ id, size: encoded.length, name, path });
    console.log(id, src.length, '->', encoded.length);
  }
  if (pending.length) {
    backup = await mkdtemp(root + '-before-v4-');
    console.log('Backup:', backup);
    await mkdir(join(backup, 'maps'));
    db.prepare('VACUUM INTO ?').run(join(backup, 'app.db'));
    for (const { name, path } of pending) {
      if (name) await copyFile(path, join(backup, 'maps', name), constants.COPYFILE_EXCL);
    }
    // Atomic per-file renames; a rerun also repairs byte counts after interruption.
    db.exec('BEGIN IMMEDIATE');
    const replaced = [];
    try {
      for (const row of pending) {
        if (row.name) {
          await rename(join(stage, row.name), row.path);
          replaced.push(row);
        }
        update.run(row.size, row.id);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      for (const { name, path } of replaced) {
        await copyFile(join(backup, 'maps', name), join(stage, name));
        await rename(join(stage, name), path);
      }
      throw err;
    }
  }
  console.log('Updated', pending.length, 'of', maps.length, 'published maps.');
} finally {
  db.close();
  if (stage) await rm(stage, { recursive: true, force: true });
}
