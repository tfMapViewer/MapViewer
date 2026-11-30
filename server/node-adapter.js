// Node platform adapter for the shared Fetch application core.
// Handles SQLite (node:sqlite), local disk map/thumbnail storage, in-memory rate limiting,
// local static files, and node:http <-> Web Request/Response streaming conversion.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { createReadStream, mkdirSync } from 'node:fs';
import { link, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DatabaseSync } from 'node:sqlite';
import { createApp, etagMatches, imageKind, SECURITY_HEADERS } from './app.js';
import { normalizeSort, SQL } from './sql.js';
import { trafficCounter } from './traffic.js';

const STATIC_TYPES = Object.freeze({
  '.wasm': 'application/wasm',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
});

const LOOPBACK_HOST_RE = /^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i;

export function initNodeDatabase(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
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
    CREATE TABLE IF NOT EXISTS map_modio_downloads (
      map_id TEXT PRIMARY KEY REFERENCES maps(id) ON DELETE CASCADE,
      downloads INTEGER NOT NULL CHECK (downloads >= 0)
    );
    CREATE TABLE IF NOT EXISTS votes (
      map_id TEXT NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
      voter TEXT NOT NULL,
      value INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (map_id, voter)
    );
  `);
}

export function createNodeStore(db) {
  initNodeDatabase(db);
  const countVisit = trafficCounter(db);

  const q = {
    ping: db.prepare(SQL.PING),
    exists: db.prepare(SQL.MAP_EXISTS),
    getWithVote: db.prepare(SQL.GET_MAP_WITH_VOTE),
    getDiscovery: db.prepare(SQL.GET_MAP_DISCOVERY),
    insert: db.prepare(SQL.INSERT_MAP),
    update: db.prepare(SQL.UPDATE_MAP),
    remove: db.prepare(SQL.DELETE_MAP),
    countListed: db.prepare(SQL.COUNT_LISTED),
    sitemapIds: db.prepare(SQL.LIST_SITEMAP_IDS),
    list: {
      new: db.prepare(SQL.listMaps('new')),
      hot: db.prepare(SQL.listMaps('hot')),
      top: db.prepare(SQL.listMaps('top')),
    },
    pageSummaries: {
      new: db.prepare(SQL.listPageSummaries('new')),
      hot: db.prepare(SQL.listPageSummaries('hot')),
      top: db.prepare(SQL.listPageSummaries('top')),
    },
    upsertVoteIfListed: db.prepare(SQL.UPSERT_VOTE_IF_LISTED),
    deleteVoteIfListed: db.prepare(SQL.DELETE_VOTE_IF_LISTED),
    tally: db.prepare(SQL.TALLY_MAP_VOTES),
    myVote: db.prepare('SELECT value FROM votes WHERE map_id = ? AND voter = ?'),
  };

  return {
    ping() {
      q.ping.get();
    },
    mapExists(id) {
      return Boolean(q.exists.get(id));
    },
    getMap(id, voter = '') {
      return q.getWithVote.get(voter, id) ?? null;
    },
    getMapDiscovery(id) {
      return q.getDiscovery.get(id) ?? null;
    },
    insertMap(item) {
      q.insert.run(
        item.id,
        item.title,
        item.author,
        item.source_name,
        item.owner_hash,
        item.listed,
        item.created_at,
        item.bytes,
        item.stats,
      );
    },
    updateMap(id, patch, voter = '') {
      const updated = q.update.get(patch.title, patch.author, patch.listed, id);
      if (!updated) return null;
      const vote = voter ? (q.myVote.get(id, voter)?.value ?? 0) : 0;
      return { ...updated, my_vote: vote };
    },
    deleteMap(id) {
      q.remove.run(id);
    },
    listMaps(sort, limit, offset, voter) {
      const key = normalizeSort(sort);
      return {
        total: q.countListed.get().n,
        rows: q.list[key].all(voter, limit, offset),
      };
    },
    countListed() {
      return q.countListed.get().n;
    },
    listSitemapIds(limit, offset) {
      return q.sitemapIds.all(limit, offset).map(r => r.id);
    },
    listPageSummaries(sort, limit, offset) {
      return q.pageSummaries[normalizeSort(sort)].all(limit, offset);
    },
    castVote(id, voter, value, now) {
      db.exec('BEGIN IMMEDIATE');
      try {
        if (value) q.upsertVoteIfListed.run(voter, value, now, id);
        else q.deleteVoteIfListed.run(id, voter, id);
        q.tally.run(id);
        const row = q.getWithVote.get(voter, id) ?? null;
        db.exec('COMMIT');
        return row;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    recordVisit(day, now, entries) {
      countVisit.recordEntries(day, now, entries);
    },
  };
}

export function createNodeBlobs(dataDir, fsOps = {}) {
  const fsp = { link, open, rm, stat, writeFile, ...fsOps };
  const mapsDir = join(dataDir, 'maps');
  mkdirSync(mapsDir, { recursive: true });
  const mapPath = id => join(mapsDir, id + '.tf3map');
  const thumbPath = id => join(mapsDir, id + '.webp');

  async function writeExclusiveFallback(target, bytes) {
    let fh;
    try {
      fh = await fsp.open(target, 'wx');
    } catch (err) {
      if (err?.code === 'EEXIST') return false;
      throw err;
    }
    try {
      await fh.writeFile(bytes);
      await fh.close();
      fh = null;
      return true;
    } catch (err) {
      if (fh) await fh.close().catch(() => {});
      await fsp.rm(target, { force: true }).catch(() => {});
      throw err;
    }
  }

  async function writeAtomicExclusive(target, bytes) {
    const tmp = target + '.tmp.' + randomBytes(6).toString('hex');
    try {
      await fsp.writeFile(tmp, bytes, { flag: 'wx' });
      try {
        await fsp.link(tmp, target);
        return true;
      } catch (err) {
        if (err?.code === 'EEXIST') return false;
        if (err?.code === 'EXDEV' || err?.code === 'EPERM' || err?.code === 'ENOTSUP' || err?.code === 'ENOSYS') {
          return await writeExclusiveFallback(target, bytes);
        }
        throw err;
      }
    } finally {
      await fsp.rm(tmp, { force: true }).catch(() => {});
    }
  }

  async function readFileBlob(file, fixedType) {
    let info;
    try { info = await fsp.stat(file); } catch { return null; }
    let contentType = fixedType;
    if (!contentType) {
      const head = Buffer.alloc(12);
      const fh = await fsp.open(file);
      try { await fh.read(head, 0, 12, 0); } finally { await fh.close(); }
      contentType = imageKind(head) || 'application/octet-stream';
    }
    const etag = 'W/"' + info.size.toString(36) + '-' + info.mtimeMs.toString(36) + '"';
    let stream = null;
    return {
      size: info.size,
      etag,
      contentType,
      get body() {
        stream ??= createReadStream(file);
        return Readable.toWeb(stream);
      },
      cancel() {
        stream?.destroy();
      },
    };
  }

  return {
    putMap(id, payload) {
      return writeAtomicExclusive(mapPath(id), payload);
    },
    putThumb(id, thumb) {
      return writeAtomicExclusive(thumbPath(id), thumb);
    },
    getMap(id) {
      return readFileBlob(mapPath(id), 'application/octet-stream');
    },
    getThumb(id) {
      return readFileBlob(thumbPath(id), null);
    },
    async delete(id, kinds = ['map', 'thumb']) {
      if (kinds.includes('map')) await fsp.rm(mapPath(id), { force: true });
      if (kinds.includes('thumb')) await fsp.rm(thumbPath(id), { force: true });
    },
  };
}

export function createMemoryRateLimiter() {
  const buckets = new Map();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [k, b] of buckets) {
      if (now - b.start > 3600_000) buckets.delete(k);
    }
  }, 600_000);
  timer.unref();

  return {
    allow(kind, ip, perHour) {
      const key = kind + ':' + ip;
      const now = Date.now();
      let bucket = buckets.get(key);
      if (!bucket || now - bucket.start > 3600_000) {
        bucket = { start: now, n: 0 };
        buckets.set(key, bucket);
      }
      return ++bucket.n <= perHour;
    },
    close() {
      clearInterval(timer);
    },
  };
}

export function createNodeAssets({ rootDir, clientDir, publicDir, nodeEnv }) {
  return {
    async readHtmlShell(english) {
      try {
        return await readFile(join(clientDir, english ? 'index.en.html' : 'index.html'), 'utf8');
      } catch (err) {
        if (err.code === 'ENOENT' && !english && nodeEnv !== 'production') {
          return await readFile(join(rootDir, 'index.html'), 'utf8');
        }
        throw err;
      }
    },
    async serveStatic(request, url) {
      let rel;
      try { rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, ''); } catch { return null; }
      if (!rel || rel === 'index.html') return null;
      for (const [base, isBuilt] of [[clientDir, true], [publicDir, false]]) {
        const file = join(base, rel);
        if (!file.startsWith(base + '/')) continue;
        let info;
        try { info = await stat(file); } catch { continue; }
        if (!info.isFile()) continue;
        const type = STATIC_TYPES[extname(file)];
        if (!type) return null;
        const cache = isBuilt && rel.startsWith('bundle/')
          ? 'public, max-age=31536000, immutable'
          : rel.startsWith('assets/') && extname(file) === '.svg'
            ? 'public, max-age=3600'
            : 'no-cache';
        const etag = 'W/"' + info.size.toString(36) + '-' + info.mtimeMs.toString(36) + '"';
        const headers = new Headers(SECURITY_HEADERS);
        if (isBuilt && /^bundle\/(?:save-parser|routing-replay)-worker-[\w-]+\.js$/.test(rel)) {
          headers.set(
            'Content-Security-Policy',
            SECURITY_HEADERS['Content-Security-Policy'].replace("script-src 'self'", "script-src 'self' 'wasm-unsafe-eval'"),
          );
        }
        headers.set('Cache-Control', cache);
        headers.set('ETag', etag);
        if (etagMatches(request.headers.get('if-none-match'), etag)) {
          return new Response(null, { status: 304, headers });
        }
        headers.set('Content-Type', type);
        headers.set('Content-Length', String(info.size));
        if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
        return new Response(Readable.toWeb(createReadStream(file)), { status: 200, headers });
      }
      return null;
    },
  };
}

function toWebRequest(req, { trustProxy, nodeEnv }) {
  const host = req.headers.host || '127.0.0.1';
  const isLoopback = LOOPBACK_HOST_RE.test(host);
  const isHttps = (trustProxy && req.headers['x-forwarded-proto'] === 'https')
    || (nodeEnv === 'production' && !isLoopback);
  const url = `${isHttps ? 'https' : 'http'}://${host}${req.url || '/'}`;
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item);
    } else {
      headers.set(name, value);
    }
  }
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  return new Request(url, {
    method: req.method,
    headers,
    ...(hasBody ? { body: Readable.toWeb(req), duplex: 'half' } : {}),
  });
}

async function writeWebResponse(req, res, response) {
  const outHeaders = {};
  for (const [k, v] of response.headers.entries()) {
    if (k === 'set-cookie') continue;
    outHeaders[k] = v;
  }
  const setCookies = response.headers.getSetCookie?.() ?? [];
  if (setCookies.length === 1) outHeaders['set-cookie'] = setCookies[0];
  else if (setCookies.length > 1) outHeaders['set-cookie'] = setCookies;
  if (response.status === 413 && !req.complete) outHeaders.connection = 'close';

  res.writeHead(response.status, outHeaders);
  if (!response.body || req.method === 'HEAD') {
    await response.body?.cancel().catch(() => {});
    res.end();
    return;
  }
  try {
    await pipeline(Readable.fromWeb(response.body), res);
  } catch (err) {
    if (err?.code !== 'ERR_STREAM_PREMATURE_CLOSE' && err?.code !== 'ECONNRESET' && err?.code !== 'EPIPE') {
      if (!res.destroyed) res.destroy(err);
    }
  }
}

export function createNodeServer(options = {}) {
  const rootDir = resolve(options.rootDir || '.');
  const clientDir = options.clientDir || join(rootDir, 'dist', 'client');
  const publicDir = options.publicDir || join(rootDir, 'public');
  const dataDir = resolve(options.dataDir || join(rootDir, 'data'));
  const trustProxy = Boolean(options.trustProxy);
  const nodeEnv = options.nodeEnv || '';

  mkdirSync(join(dataDir, 'maps'), { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'app.db'));
  const baseStore = createNodeStore(db);
  const baseBlobs = createNodeBlobs(dataDir);
  const store = options.wrapStore ? options.wrapStore(baseStore, db) : baseStore;
  const blobs = options.wrapBlobs ? options.wrapBlobs(baseBlobs) : baseBlobs;
  const rateLimit = options.rateLimit || createMemoryRateLimiter();
  const assets = options.assets || createNodeAssets({ rootDir, clientDir, publicDir, nodeEnv });

  const app = createApp({
    store,
    blobs,
    rateLimit,
    assets,
    maxUploadBytes: options.maxUploadBytes ?? 64 * 1048576,
    maxInflatedBytes: options.maxInflatedBytes ?? 256 * 1048576,
    publishPerHour: options.publishPerHour ?? 20,
    votesPerHour: options.votesPerHour ?? 300,
    adminToken: options.adminToken ?? '',
    defaultEnglish: Boolean(options.defaultEnglish),
    adsenseMode: options.adsenseMode,
    kofiEnabled: options.kofiEnabled,
    kofiHandle: options.kofiHandle,
    adsTxtPublisher: options.adsTxtPublisher,
    adsTxtHosts: options.adsTxtHosts,
    englishHosts: options.englishHosts ?? '',
    indexableHosts: options.indexableHosts ?? '*',
    trustProxy,
    generateId: options.generateId,
    now: options.now,
    clientIp(request, meta) {
      if (trustProxy) {
        const forwarded = request.headers.get('x-forwarded-for');
        if (forwarded) return forwarded.split(',')[0].trim();
      }
      return meta?.remoteAddress || '';
    },
  });

  const server = createServer(async (req, res) => {
    try {
      const webReq = toWebRequest(req, { trustProxy, nodeEnv });
      const response = await app.fetch(webReq, { remoteAddress: req.socket.remoteAddress || '' });
      await writeWebResponse(req, res, response);
    } catch (err) {
      console.error(err);
      if (!res.headersSent) {
        res.writeHead(400, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: '请求格式错误' }));
      } else {
        res.destroy();
      }
    }
  });

  let closed = false;
  server.on('close', () => {
    if (closed) return;
    closed = true;
    rateLimit.close?.();
    try { db.close(); } catch {}
  });

  return server;
}
