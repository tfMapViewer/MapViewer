import { createHash } from 'node:crypto';
import { SQL } from './sql.js';

// Empty scope and map IDs keep historical page and shared-map totals readable.
export const LOCAL_OPEN_SCOPE = '@local_open';
export const COMMUNITY_SCOPE = '@community';
export const SAVE_PREFIX = '@sav:';

export function trafficDay(now = Date.now()) {
  return new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
}

export function trafficDigest(day, scope, visitor) {
  return createHash('sha256').update(day + '/' + scope + '/' + visitor).digest('hex');
}

export function visitScopes(event) {
  if (!event || typeof event.visitor !== 'string' || !/^[a-f0-9]{32}$/.test(event.visitor)) return null;
  if (Object.keys(event).some(k => !['visitor', 'type', 'map', 'sourceSha256'].includes(k))) return null;
  const { type, map, sourceSha256 } = event;
  if (type === 'local_open' && map === undefined) {
    // Older clients reported local opens before the file fingerprint was included.
    if (sourceSha256 === undefined) return [LOCAL_OPEN_SCOPE];
    if (typeof sourceSha256 === 'string' && /^[0-9a-f]{64}$/.test(sourceSha256)) {
      return [LOCAL_OPEN_SCOPE, SAVE_PREFIX + sourceSha256];
    }
    return null;
  }
  if (sourceSha256 !== undefined) return null;
  if (type === 'community_open' && map === undefined) return ['', COMMUNITY_SCOPE];
  if ((type === 'page_view' && map === undefined) || (type === undefined && map === '')) return [''];
  if ((type === 'shared_open' || type === undefined) && typeof map === 'string' && /^[A-Za-z0-9]{10}$/.test(map)) return [map];
  return null;
}

export function ensureTrafficTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS traffic_daily (
      day TEXT NOT NULL, map_id TEXT NOT NULL, visitors INTEGER NOT NULL,
      views INTEGER NOT NULL, last_seen INTEGER NOT NULL, PRIMARY KEY(day, map_id)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS traffic_seen (
      day TEXT NOT NULL, map_id TEXT NOT NULL, digest TEXT NOT NULL,
      PRIMARY KEY(day, map_id, digest)
    ) WITHOUT ROWID;
  `);
}

export function trafficCounter(db) {
  ensureTrafficTables(db);
  const clear = db.prepare(SQL.CLEAR_OLD_TRAFFIC_SEEN);
  const seen = db.prepare(SQL.INSERT_TRAFFIC_SEEN);
  const add = db.prepare(SQL.UPSERT_TRAFFIC_DAILY_NODE);
  let activeDay;
  function recordEntries(day, now, entries) {
    db.exec('BEGIN IMMEDIATE');
    try {
      if (activeDay !== day) clear.run(day);
      for (const { scope, digest } of entries) {
        const { changes } = seen.run(day, scope, digest);
        add.run(day, scope, changes, now);
      }
      db.exec('COMMIT');
      activeDay = day;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function count(visitor, scopes, now = Date.now()) {
    const day = trafficDay(now);
    const entries = scopes.map(scope => ({ scope, digest: trafficDigest(day, scope, visitor) }));
    recordEntries(day, now, entries);
  }
  count.recordEntries = recordEntries;
  return count;
}
