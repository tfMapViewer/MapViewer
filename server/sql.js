// Shared SQL statements compatible with both Node node:sqlite and Cloudflare D1.
// Ranking uses sign-preserving squaring for "hot" to match (score / age^1.5) without SQLite's power().
const hotVotes = '(up - down + 1.0)';
const hotAge = '((unixepoch() - created_at / 1000) / 3600.0 + 2)';

export const RANK_ORDER = Object.freeze({
  new: 'created_at DESC, id',
  top: 'up - down DESC, up DESC, created_at DESC, id',
  hot: `(CASE WHEN ${hotVotes} < 0 THEN -1.0 ELSE 1.0 END) * ${hotVotes} * ${hotVotes} / (${hotAge} * ${hotAge} * ${hotAge}) DESC, created_at DESC, id`,
});

export function normalizeSort(sort) {
  return sort === 'hot' || sort === 'top' ? sort : 'new';
}

export const SQL = Object.freeze({
  PING: 'SELECT id FROM maps LIMIT 1',
  MAP_EXISTS: 'SELECT id FROM maps WHERE id = ?',
  GET_MAP_WITH_VOTE: `SELECT maps.*, coalesce((SELECT value FROM votes WHERE map_id = maps.id AND voter = ?), 0) AS my_vote
    FROM maps WHERE id = ?`,
  GET_MAP_DISCOVERY: 'SELECT id, listed, title, author, stats FROM maps WHERE id = ?',
  INSERT_MAP: `INSERT INTO maps (id, title, author, source_name, owner_hash, listed, created_at, bytes, stats)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  UPDATE_MAP: `UPDATE maps
    SET title = coalesce(?, title), author = coalesce(?, author), listed = coalesce(?, listed)
    WHERE id = ? RETURNING *`,
  DELETE_MAP: 'DELETE FROM maps WHERE id = ?',
  COUNT_LISTED: 'SELECT count(*) AS n FROM maps WHERE listed = 1',
  LIST_SITEMAP_IDS: 'SELECT id FROM maps WHERE listed = 1 ORDER BY id LIMIT ? OFFSET ?',
  listMaps: sort => `SELECT maps.*, coalesce((SELECT value FROM votes WHERE map_id = maps.id AND voter = ?), 0) AS my_vote
    FROM maps WHERE listed = 1 ORDER BY ${RANK_ORDER[normalizeSort(sort)]} LIMIT ? OFFSET ?`,
  listPageSummaries: sort => `SELECT id, title FROM maps WHERE listed = 1 ORDER BY ${RANK_ORDER[normalizeSort(sort)]} LIMIT ? OFFSET ?`,
  UPSERT_VOTE_IF_LISTED: `INSERT INTO votes SELECT id, ?, ?, ? FROM maps WHERE id = ? AND listed = 1
    ON CONFLICT(map_id, voter) DO UPDATE SET value = excluded.value, created_at = excluded.created_at`,
  DELETE_VOTE_IF_LISTED: `DELETE FROM votes WHERE map_id = ? AND voter = ?
    AND EXISTS (SELECT 1 FROM maps WHERE id = ? AND listed = 1)`,
  TALLY_MAP_VOTES: `UPDATE maps
    SET up = (SELECT count(*) FROM votes WHERE map_id = ?1 AND value = 1),
        down = (SELECT count(*) FROM votes WHERE map_id = ?1 AND value = -1)
    WHERE id = ?1`,
  CLEAR_OLD_TRAFFIC_SEEN: 'DELETE FROM traffic_seen WHERE day < ?',
  INSERT_TRAFFIC_SEEN: 'INSERT OR IGNORE INTO traffic_seen VALUES (?, ?, ?)',
  UPSERT_TRAFFIC_DAILY_NODE: `INSERT INTO traffic_daily VALUES (?, ?, ?, 1, ?)
    ON CONFLICT(day, map_id) DO UPDATE SET visitors = visitors + excluded.visitors,
    views = views + 1, last_seen = excluded.last_seen`,
  UPSERT_TRAFFIC_DAILY_TRIGGERED: `INSERT INTO traffic_daily VALUES (?, ?, 0, 1, ?)
    ON CONFLICT(day, map_id) DO UPDATE SET views = views + 1, last_seen = excluded.last_seen`,
});
