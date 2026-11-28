import { siteLanguageResolver } from '../dist/node/i18n/request-language.js';
import { englishError } from './messages.js';
import { payloadErrorText } from '../dist/node/i18n/payload.js';
import { discovery, robots } from './discovery.js';
import { trafficCounter, visitScopes } from './traffic.js';
// TF3 map share server: static files + JSON API. Node >= 22.13, no dependencies.
// Map payloads live on disk (DATA_DIR/maps), metadata and votes in SQLite (DATA_DIR/app.db).
import { createServer } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { decodeMap, summarize, PayloadError, SUPPORTED_VERSIONS } from '../dist/node/shared/mapdata.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const CLIENT = join(ROOT, 'dist', 'client');
const PUBLIC = join(ROOT, 'public');
const env = process.env;
const PORT = Number(env.PORT || 8080), HOST = env.HOST || '0.0.0.0';
const DATA = resolve(env.DATA_DIR || join(ROOT, 'data'));
const MAX_UPLOAD = Number(env.MAX_UPLOAD_MB || 64) * 1048576;
const MAX_INFLATED = 256 * 1048576, MAX_THUMB = 600 * 1024;
const TRUST_PROXY = env.TRUST_PROXY === '1';
const englishRequest = siteLanguageResolver(env.ENGLISH_HOSTS);
const ADMIN_TOKEN = env.ADMIN_TOKEN || '';
const PUBLISH_PER_HOUR = Number(env.PUBLISH_PER_HOUR || 20), VOTES_PER_HOUR = Number(env.VOTES_PER_HOUR || 300);

await mkdir(join(DATA, 'maps'), { recursive: true });
const db = new DatabaseSync(join(DATA, 'app.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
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
const countVisit = trafficCounter(db);
const hotOrder = '(up - down + 1.0) / power((unixepoch() - created_at / 1000) / 3600.0 + 2, 1.5) DESC, created_at DESC, id';
const q = {
  insert: db.prepare(`INSERT INTO maps (id, title, author, source_name, owner_hash, listed, created_at, bytes, stats)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  get: db.prepare('SELECT * FROM maps WHERE id = ?'),
  exists: db.prepare('SELECT 1 FROM maps WHERE id = ?'),
  // Ranking: net score with a gentle age decay so new maps can surface ("hot"), or plain net score ("top").
  hot: db.prepare(`SELECT * FROM maps WHERE listed = 1 ORDER BY ${hotOrder} LIMIT ? OFFSET ?`),
  top: db.prepare('SELECT * FROM maps WHERE listed = 1 ORDER BY up - down DESC, up DESC, created_at DESC LIMIT ? OFFSET ?'),
  newest: db.prepare('SELECT * FROM maps WHERE listed = 1 ORDER BY created_at DESC, id LIMIT ? OFFSET ?'),
  count: db.prepare('SELECT count(*) AS n FROM maps WHERE listed = 1'),
  myVote: db.prepare('SELECT value FROM votes WHERE map_id = ? AND voter = ?'),
  upsertVote: db.prepare(`INSERT INTO votes (map_id, voter, value, created_at) VALUES (?, ?, ?, ?)
                          ON CONFLICT (map_id, voter) DO UPDATE SET value = excluded.value, created_at = excluded.created_at`),
  deleteVote: db.prepare('DELETE FROM votes WHERE map_id = ? AND voter = ?'),
  tally: db.prepare(`UPDATE maps SET up = (SELECT count(*) FROM votes WHERE map_id = ?1 AND value = 1),
                                     down = (SELECT count(*) FROM votes WHERE map_id = ?1 AND value = -1) WHERE id = ?1`),
  update: db.prepare('UPDATE maps SET title = ?, author = ?, listed = ? WHERE id = ?'),
  remove: db.prepare('DELETE FROM maps WHERE id = ?'),
};

const ranking = sort => sort === 'hot' ? q.hot : sort === 'top' ? q.top : q.newest;
const searchPages = discovery(db, ranking);

const sha = s => createHash('sha256').update(s).digest('hex');
const ID_CHARS = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newId() {
  for (;;) {
    const id = Array.from(randomBytes(10), b => ID_CHARS[b % ID_CHARS.length]).join('');
    if (!q.exists.get(id)) return id;
  }
}
const ID_RE = /^[A-Za-z0-9]{10}$/;
const mapFile = id => join(DATA, 'maps', id + '.tf3map');
const thumbFile = id => join(DATA, 'maps', id + '.webp');

function publicMap(row, voter) {
  return {
    id: row.id, title: row.title, author: row.author, sourceName: row.source_name, listed: !!row.listed,
    createdAt: row.created_at, bytes: row.bytes, stats: JSON.parse(row.stats), up: row.up, down: row.down,
    score: row.up - row.down, myVote: voter ? (q.myVote.get(row.id, voter)?.value ?? 0) : 0,
  };
}

// ---- tiny per-IP rate limiter (in memory; fine for one process)
const buckets = new Map();
function allow(kind, ip, perHour) {
  const key = kind + ':' + ip, now = Date.now();
  let b = buckets.get(key);
  if (!b || now - b.start > 3600_000) buckets.set(key, b = { start: now, n: 0 });
  return ++b.n <= perHour;
}
setInterval(() => { const now = Date.now(); for (const [k, b] of buckets) if (now - b.start > 3600_000) buckets.delete(k); }, 600_000).unref();

// ---- helpers
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
function send(res, status, body, headers = {}) {
  const data = typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(data);
}
function readBody(req, limit) {
  return new Promise((ok, fail) => {
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > limit) return fail(new HttpError(413, '上传内容过大（上限 ' + Math.round(limit / 1048576) + ' MB）'));
    const chunks = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > limit) { req.destroy(); fail(new HttpError(413, '上传内容过大')); } else chunks.push(c); });
    req.on('end', () => ok(Buffer.concat(chunks)));
    req.on('error', fail);
  });
}
async function readJson(req) {
  const body = await readBody(req, 64 * 1024);
  try { return JSON.parse(body.toString('utf8') || '{}'); } catch { throw new HttpError(400, '请求格式错误'); }
}
function clientIp(req) {
  if (TRUST_PROXY) { const f = req.headers['x-forwarded-for']; if (f) return String(f).split(',')[0].trim(); }
  return req.socket.remoteAddress || '';
}
function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) { const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); }
  return out;
}
// Anonymous voter identity: a random id in an HttpOnly cookie (no accounts in v1).
function voterOf(req, res) {
  let v = cookies(req).tf3v;
  if (!v || !/^[A-Za-z0-9_-]{22,64}$/.test(v)) {
    v = randomBytes(18).toString('base64url');
    const secure = TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    res.setHeader('Set-Cookie', `tf3v=${v}; Path=/; Max-Age=63072000; HttpOnly; SameSite=Lax${secure}`);
  }
  return v;
}
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}
function ownerOk(req, row) {
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token) return false;
  if (ADMIN_TOKEN && token.length === ADMIN_TOKEN.length && timingSafeEqual(Buffer.from(token), Buffer.from(ADMIN_TOKEN))) return true;
  return timingSafeEqual(Buffer.from(sha(token)), Buffer.from(row.owner_hash));
}
const cleanText = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
function imageKind(b) {
  if (b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (b.length > 8 && b[0] === 0x89 && b.toString('ascii', 1, 4) === 'PNG') return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  return null;
}

// ---- publish: body = u32 metaLen | meta JSON | u32 thumbLen | thumbnail | gzip map payload
async function publish(req, res) {
  if (!sameOrigin(req)) throw new HttpError(403, '请刷新本站页面后重试');
  if (!allow('publish', clientIp(req), PUBLISH_PER_HOUR)) throw new HttpError(429, '发布太频繁，请稍后再试');
  const body = await readBody(req, MAX_UPLOAD);
  if (body.length < 8) throw new HttpError(400, '上传内容不完整');
  const ml = body.readUInt32LE(0);
  if (ml > 16384 || 8 + ml > body.length) throw new HttpError(400, '上传内容不完整');
  let meta;
  try { meta = JSON.parse(body.toString('utf8', 4, 4 + ml)); } catch { throw new HttpError(400, '发布信息格式错误'); }
  const tl = body.readUInt32LE(4 + ml);
  if (tl > MAX_THUMB || 8 + ml + tl > body.length) throw new HttpError(400, '缩略图过大或不完整');
  const thumb = body.subarray(8 + ml, 8 + ml + tl), payload = body.subarray(8 + ml + tl);
  if (tl && !imageKind(thumb)) throw new HttpError(400, '缩略图格式不支持');
  let map;
  try {
    const raw = gunzipSync(payload, { maxOutputLength: MAX_INFLATED });
    map = await decodeMap(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
  } catch (err) {
    throw new HttpError(400, err instanceof PayloadError ? err.message : '地图数据无法解压或已损坏');
  }
  if (!SUPPORTED_VERSIONS.includes(map.version)) throw new HttpError(400, '查看器暂不支持这份存档，请选择其他存档。');
  if (!map.sourceSha256) throw new HttpError(400, '请刷新页面并重新打开原始存档后再发布。');
  const stats = summarize(map);
  const title = cleanText(meta.title, 60) || cleanText(meta.sourceName, 60).replace(/\.sav$/i, '') || (englishRequest(req) ? 'Untitled map' : '未命名地图');
  const id = newId(), token = randomBytes(24).toString('base64url');
  const tmp = mapFile(id) + '.tmp';
  await writeFile(tmp, payload);
  await rename(tmp, mapFile(id));
  if (tl) await writeFile(thumbFile(id), thumb);
  q.insert.run(id, title, cleanText(meta.author, 30), cleanText(meta.sourceName, 120), sha(token),
    meta.listed === false ? 0 : 1, Date.now(), payload.length, JSON.stringify(stats));
  send(res, 201, { ...publicMap(q.get.get(id)), ownerToken: token, url: '/m/' + id });
}

async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean).slice(1); // after "api"
  const method = req.method;
  if (parts[0] !== 'maps') throw new HttpError(404, '找不到请求的内容');
  if (parts.length === 1) {
    if (method === 'POST') return publish(req, res);
    if (method !== 'GET') throw new HttpError(405, '此操作不可用，请刷新页面后重试');
    const voter = voterOf(req, res);
    const limit = Math.min(60, Math.max(1, Number(url.searchParams.get('limit')) || 24));
    const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
    const sort = url.searchParams.get('sort');
    const stmt = ranking(sort);
    return send(res, 200, { total: q.count.get().n, maps: stmt.all(limit, offset).map(r => publicMap(r, voter)) });
  }
  const id = parts[1];
  if (!ID_RE.test(id)) throw new HttpError(404, '地图不存在');
  const row = q.get.get(id);
  if (!row) throw new HttpError(404, '地图不存在或已被作者删除');
  const sub = parts[2];
  if (!sub) {
    if (method === 'GET') return send(res, 200, publicMap(row, voterOf(req, res)));
    if (!sameOrigin(req)) throw new HttpError(403, '请刷新本站页面后重试');
    if (!ownerOk(req, row)) throw new HttpError(403, '只有发布者可以管理这张地图');
    if (method === 'PATCH') {
      const b = await readJson(req);
      q.update.run(b.title !== undefined ? cleanText(b.title, 60) || row.title : row.title,
        b.author !== undefined ? cleanText(b.author, 30) : row.author,
        b.listed !== undefined ? (b.listed ? 1 : 0) : row.listed, id);
      return send(res, 200, publicMap(q.get.get(id), voterOf(req, res)));
    }
    if (method === 'DELETE') {
      q.remove.run(id);
      await rm(mapFile(id), { force: true });
      await rm(thumbFile(id), { force: true });
      return send(res, 200, { ok: true });
    }
    throw new HttpError(405, '此操作不可用，请刷新页面后重试');
  }
  if (sub === 'data' && method === 'GET') return sendFile(req, res, mapFile(id), 'application/octet-stream', 'private, no-cache');
  if (sub === 'thumb' && method === 'GET') return sendFile(req, res, thumbFile(id), null, 'public, no-cache');
  if (sub === 'vote' && method === 'POST') {
    if (!sameOrigin(req)) throw new HttpError(403, '请刷新本站页面后重试');
    if (!row.listed) throw new HttpError(400, '这张地图未在社区展示，无法投票');
    if (!allow('vote', clientIp(req), VOTES_PER_HOUR)) throw new HttpError(429, '操作太频繁，请稍后再试');
    const voter = voterOf(req, res), { value } = await readJson(req);
    if (![1, 0, -1].includes(value)) throw new HttpError(400, '投票值无效');
    db.exec('BEGIN');
    try {
      if (value) q.upsertVote.run(id, voter, value, Date.now()); else q.deleteVote.run(id, voter);
      q.tally.run(id);
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    return send(res, 200, publicMap(q.get.get(id), voter));
  }
  throw new HttpError(404, '找不到请求的内容');
}

async function sendFile(req, res, file, type, cache, info) {
  try { info ??= await stat(file); } catch { throw new HttpError(404, '文件不存在'); }
  if (!type) { const head = Buffer.alloc(12); const fh = await open(file); await fh.read(head, 0, 12, 0); await fh.close(); type = imageKind(head) || 'application/octet-stream'; }
  const etag = 'W/"' + info.size.toString(36) + '-' + info.mtimeMs.toString(36) + '"';
  const validators = req.headers['if-none-match']?.split(',').map(tag => tag.trim().replace(/^W\//, ''));
  if (validators?.some(tag => tag === '*' || tag === etag.slice(2))) { res.writeHead(304, { ETag: etag, 'Cache-Control': cache }); return res.end(); }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': info.size, 'Cache-Control': cache, ETag: etag });
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).pipe(res);
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
async function readIndexHtml(english) {
  try {
    return await readFile(join(CLIENT, english ? 'index.en.html' : 'index.html'), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT' && !english && env.NODE_ENV !== 'production') {
      return await readFile(join(ROOT, 'index.html'), 'utf8');
    }
    throw err;
  }
}
async function staticFile(req, res, url) {
  let rel;
  try { rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, ''); } catch { return false; }
  if (!rel || rel === 'index.html') return false;
  for (const [root, isBuilt] of [[CLIENT, true], [PUBLIC, false]]) {
    const file = join(root, rel);
    if (!file.startsWith(root + '/')) continue;
    let info;
    try { info = await stat(file); } catch { continue; }
    if (!info.isFile()) continue;
    const type = TYPES[extname(file)];
    if (!type) return false;
    const cache = isBuilt && rel.startsWith('bundle/')
      ? 'public, max-age=31536000, immutable'
      : rel.startsWith('assets/') && extname(file) === '.svg'
        ? 'public, max-age=3600'
        : 'no-cache';
    await sendFile(req, res, file, type, cache, info);
    return true;
  }
  return false;
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; worker-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
};

export const server = createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  const url = new URL(req.url, 'http://local');
  try {
    if (url.pathname.startsWith('/api/') || url.pathname === '/healthz') res.setHeader('X-Robots-Tag', 'noindex');
    if (url.pathname === '/api/visit') {
      if (req.method !== 'POST') throw new HttpError(405, '此操作不可用');
      if (!sameOrigin(req) || req.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, '请求来源无效');
      if (req.headers['content-type'] !== 'application/json') throw new HttpError(415, '请求格式错误');
      let event;
      try { event = JSON.parse(await readBody(req, 256)); }
      catch (error) { throw error instanceof HttpError ? error : new HttpError(400, '请求格式错误'); }
      const scopes = visitScopes(event);
      if (scopes === null) throw new HttpError(400, '请求格式错误');
      if (event.map && !q.exists.get(event.map)) throw new HttpError(404, '地图不存在');
      countVisit(event.visitor, scopes);
      res.writeHead(204, { 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, '此操作不可用，请刷新页面后重试');
    const https = (TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https') || env.NODE_ENV === 'production';
    const origin = (https ? 'https://' : 'http://') + req.headers.host;
    if (url.pathname === '/robots.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(robots(origin));
    }
    if (/^\/sitemap(?:-\d+)?\.xml$/.test(url.pathname) && searchPages.sitemap(res, url.pathname, origin)) return;
    if (url.pathname === '/healthz') return send(res, 200, { ok: true });
    if (url.pathname === '/index.html' || url.pathname === '/index.en.html') url.pathname = '/';
    if (url.pathname === '/' || /^\/(m\/[^/]+|local|mine|community)$/.test(url.pathname)) {
      res.setHeader('Vary', 'Cookie');
      const english = englishRequest(req);
      return searchPages.page(res, url, await readIndexHtml(english), origin, english);
    }
    if (await staticFile(req, res, url)) return;
    throw new HttpError(404, '页面不存在');
  } catch (err) {
    const status = err.status || 500;
    if (status === 500) console.error(err);
    const message = status === 500 ? '服务器内部错误' : err.message;
    if (!res.headersSent) send(res, status, { error: englishRequest(req) ? englishError(payloadErrorText(message, true)) : message });
    else res.destroy();
  }
});

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(PORT, HOST, () => console.log(`tf3-map-share listening on http://${HOST}:${PORT} (data: ${DATA})`));
}
