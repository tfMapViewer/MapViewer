CREATE TABLE IF NOT EXISTS maps (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  source_name TEXT NOT NULL DEFAULT '',
  owner_hash TEXT NOT NULL,
  listed INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  stats TEXT NOT NULL,
  up INTEGER NOT NULL DEFAULT 0,
  down INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS maps_listed_created ON maps (listed, created_at DESC);
CREATE TABLE IF NOT EXISTS votes (
  map_id TEXT NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
  voter TEXT NOT NULL,
  value INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (map_id, voter)
);
CREATE TABLE IF NOT EXISTS traffic_daily (
  day TEXT NOT NULL, map_id TEXT NOT NULL, visitors INTEGER NOT NULL,
  views INTEGER NOT NULL, last_seen INTEGER NOT NULL, PRIMARY KEY(day, map_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS traffic_seen (
  day TEXT NOT NULL, map_id TEXT NOT NULL, digest TEXT NOT NULL,
  PRIMARY KEY(day, map_id, digest)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS traffic_first_visit AFTER INSERT ON traffic_seen
BEGIN
  INSERT INTO traffic_daily VALUES (NEW.day, NEW.map_id, 1, 0, 0)
  ON CONFLICT(day, map_id) DO UPDATE SET visitors = visitors + 1;
END;
CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY, n INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_limits_expiry ON rate_limits (expires_at);
CREATE TABLE IF NOT EXISTS removed_maps (id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS publish_receipts (job_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, map_id TEXT);
