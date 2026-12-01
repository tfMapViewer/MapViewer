import { renderSiteContact } from '../dist/node/i18n/site-contact.js';
// Shared Web Fetch (Request -> Response) application core for both Node and Cloudflare Workers.
// Owns all business rules: publish validation, write consistency, permissions, voting, ranking,
// visit analytics, bilingual error localization, sharing pages, SEO, and conditional caching.
import { Buffer } from 'node:buffer';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { decodeMap, summarize, PayloadError, SUPPORTED_VERSIONS } from '../dist/node/shared/mapdata.js';
import { payloadErrorText } from '../dist/node/i18n/payload.js';
import { renderKofiLink } from '../dist/node/i18n/kofi-shell.js';
import { siteLanguageResolver } from '../dist/node/i18n/request-language.js';
import { discovery, robots } from './discovery.js';
import { englishError } from './messages.js';
import { normalizeSort } from './sql.js';
import { ByteStream } from './byte-stream.js';
import { validateMapStream } from './validate-map-stream.js';
import { trafficDay, trafficDigest, visitScopes } from './traffic.js';

export const MAX_THUMB_BYTES = 600 * 1024;
export const ID_RE = /^[A-Za-z0-9]{10}$/;
const ID_CHARS = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const randomMapId = () => Array.from(randomBytes(10), b => ID_CHARS[b % ID_CHARS.length]).join('');
const VOTER_RE = /^[A-Za-z0-9_-]{22,64}$/;

export const SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; worker-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
});

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function cleanText(value, max) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

export function imageKind(bytes) {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (b.length > 8 && b[0] === 0x89 && b.toString('ascii', 1, 4) === 'PNG') return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  return null;
}

export function etagMatches(ifNoneMatch, etag) {
  if (!ifNoneMatch || !etag) return false;
  const target = etag.trim().replace(/^W\//i, '');
  return ifNoneMatch.split(',').some(part => {
    const token = part.trim().replace(/^W\//i, '');
    return token === '*' || token === target;
  });
}

export function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function ownerOk(request, row, adminHash) {
  const auth = request.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token) return false;
  const digest = sha256Hex(token);
  if (adminHash && safeEqualHex(digest, adminHash)) return true;
  return safeEqualHex(digest, row.owner_hash);
}

function sameOrigin(request, url) {
  if (request.headers.get('sec-fetch-site') === 'cross-site') return false;
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return parsed.host === url.host && parsed.protocol === url.protocol;
  } catch {
    return false;
  }
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const key = part.slice(0, i).trim();
    const raw = part.slice(i + 1).trim();
    try { out[key] = decodeURIComponent(raw); } catch { out[key] = raw; }
  }
  return out;
}

function voterOf(request, url, trustProxy, create = false) {
  const existing = parseCookies(request.headers.get('cookie')).tf3v;
  if (existing && VOTER_RE.test(existing)) return { id: existing, cookie: null };
  if (!create) return { id: '', cookie: null };
  const id = randomBytes(18).toString('base64url');
  const secure = url.protocol === 'https:' || (trustProxy && request.headers.get('x-forwarded-proto') === 'https');
  const cookie = `tf3v=${id}; Path=/; Max-Age=63072000; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
  return { id, cookie };
}

export function publicMap(row, myVote = row.my_vote ?? 0) {
  const { defaultCamera, ...stats } = typeof row.stats === 'string' ? JSON.parse(row.stats) : row.stats;
  return {
    id: row.id,
    title: row.title,
    author: row.author,
    sourceName: row.source_name,
    listed: !!row.listed,
    createdAt: row.created_at,
    bytes: row.bytes,
    stats,
    ...(defaultCamera && { defaultCamera }),
    up: row.up,
    down: row.down,
    score: row.up - row.down,
    myVote,
  };
}

async function readLimitedBody(request, limit, declaredMessage) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > limit) {
    throw new HttpError(413, declaredMessage || ('上传内容过大（上限 ' + Math.round(limit / 1048576) + ' MB）'));
  }
  if (!request.body) return Buffer.alloc(0);
  const reader = request.body.getReader();
  const chunks = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks, length);
    length += value.byteLength;
    if (length > limit) {
      try { await reader.cancel(); } catch {}
      throw new HttpError(413, '上传内容过大');
    }
    chunks.push(value);
  }
}

function parseJsonObject(bytes, errorMessage = '请求格式错误') {
  try {
    const text = bytes.toString('utf8');
    const data = JSON.parse(text);
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch {}
  throw new HttpError(400, errorMessage);
}

const incompleteUpload = () => new HttpError(400, '上传内容不完整');
const incompleteThumb = () => new HttpError(400, '缩略图过大或不完整');
const inflatedLimitError = limit => new HttpError(413, '解压后的地图超过 ' + Math.round(limit / 1048576) + ' MB 发布上限');
const publishMetaLimit = 16384;

function readPublicationMeta(bytes) {
  const meta = parseJsonObject(bytes, '发布信息格式错误');
  if (meta.defaultCamera === undefined) return meta;
  const { cx, cy, z, angle } = meta.defaultCamera ?? {};
  if (![cx, cy, z, angle].every(Number.isFinite) || z <= 0 || angle < 0 || angle >= 360) {
    throw new HttpError(400, '发布信息格式错误');
  }
  meta.defaultCamera = { cx, cy, z, angle };
  return meta;
}

function checkThumbnail(thumb) {
  if (!thumb.length) return null;
  const type = imageKind(thumb);
  if (!type) throw new HttpError(400, '缩略图格式不支持');
  return type;
}

function checkPublicationSource(game, sourceSha256) {
  if (!SUPPORTED_VERSIONS.includes(game)) {
    throw new HttpError(400, '查看器暂不支持这份存档，请选择其他存档。');
  }
  if (!sourceSha256) {
    throw new HttpError(400, '请刷新页面并重新打开原始存档后再发布。');
  }
}

function invalidMap(error) {
  return new HttpError(400, error instanceof PayloadError ? error.message : '地图数据无法解压或已损坏');
}

export async function validatePublication(body, maxInflatedBytes, maxThumbBytes = MAX_THUMB_BYTES) {
  if (body.length < 8) throw incompleteUpload();
  const ml = body.readUInt32LE(0);
  if (ml > publishMetaLimit || 8 + ml > body.length) throw incompleteUpload();
  const publishMeta = readPublicationMeta(body.subarray(4, 4 + ml));
  const tl = body.readUInt32LE(4 + ml);
  const payloadOffset = 8 + ml + tl;
  if (tl > maxThumbBytes || payloadOffset > body.length) throw incompleteThumb();
  const thumb = body.subarray(8 + ml, payloadOffset);
  const thumbType = checkThumbnail(thumb);
  const payload = body.subarray(payloadOffset);

  let map;
  try {
    const raw = gunzipSync(payload, { maxOutputLength: maxInflatedBytes });
    if (raw[0] === 0x1f && raw[1] === 0x8b) throw new Error('Unexpected nested gzip');
    map = await decodeMap(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength), { verifyNetwork: true });
  } catch (err) {
    if (err?.code === 'ERR_BUFFER_TOO_LARGE') throw inflatedLimitError(maxInflatedBytes);
    throw invalidMap(err);
  }
  checkPublicationSource(map.version, map.sourceSha256);
  const stats = summarize(map);
  return { publishMeta, thumb, thumbType, payload, stats };
}

export async function validatePublicationStream(body, size, maxInflatedBytes) {
  const input = new ByteStream(body, incompleteUpload, size);
  const word = async () => {
    const bytes = await input.read(4, incompleteUpload);
    return new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true);
  };
  try {
    const ml = await word();
    if (ml > publishMetaLimit || 8 + ml > size) throw incompleteUpload();
    const json = await input.read(ml, incompleteUpload);
    const publishMeta = readPublicationMeta(Buffer.from(json.buffer, json.byteOffset, json.byteLength));
    const tl = await word();
    if (tl > MAX_THUMB_BYTES || input.offset + tl > size) throw incompleteThumb();
    // Copy the small cover so a view of it cannot pin the first R2 chunk.
    const thumb = Uint8Array.from(await input.read(tl, incompleteThumb));
    const thumbType = checkThumbnail(thumb);
    const payloadOffset = input.offset;
    const payloadLength = size - payloadOffset;

    let readFailure;
    // Bound the work/output from each compressed chunk before the decompressor
    // produces it. The byte reader independently caps the total inflated size.
    const compressed = input.remainder(8192, error => { readFailure = error; });
    const inflated = compressed.pipeThrough(new DecompressionStream('gzip'));
    const reader = new ByteStream(inflated, () => inflatedLimitError(maxInflatedBytes), maxInflatedBytes);
    let stats;
    try {
      stats = await validateMapStream(reader);
      if (input.offset !== size) throw incompleteUpload();
    } catch (error) {
      // Storage failures can be retried by the queue. Invalid packages cannot.
      if (readFailure) throw readFailure;
      if (error instanceof HttpError) throw error;
      throw invalidMap(error);
    } finally {
      await reader.close();
    }
    checkPublicationSource(stats.game, stats.sourceSha256);
    return { publishMeta, thumb, thumbType, payloadOffset, payloadLength, stats };
  } finally {
    await input.close();
  }
}

export function publicationRecord(publishMeta, stats, bytes, id, token, createdAt, english) {
  const title = cleanText(publishMeta.title, 60)
    || cleanText(publishMeta.sourceName, 60).replace(/\.sav$/i, '')
    || (english ? 'Untitled map' : '未命名地图');
  return {
    id,
    title,
    author: cleanText(publishMeta.author, 30),
    source_name: cleanText(publishMeta.sourceName, 120),
    owner_hash: sha256Hex(token),
    listed: publishMeta.listed === false ? 0 : 1,
    created_at: createdAt,
    bytes,
    // Keep optional publication metadata in the stored JSON for existing SQLite/D1 databases.
    stats: JSON.stringify({ ...stats, defaultCamera: publishMeta.defaultCamera }),
    up: 0,
    down: 0,
  };
}

function hostMatcher(config) {
  if (!config || config.trim() === '*') return null;
  const allowed = new Set(config.toLowerCase().split(',').map(h => h.trim()).filter(Boolean));
  return hostname => !allowed.has(hostname.toLowerCase().replace(/\.$/, ''));
}

export function createApp(options) {
  const {
    store,
    blobs,
    rateLimit,
    assets,
    maxUploadBytes = 64 * 1048576,
    maxInflatedBytes = 256 * 1048576,
    maxThumbBytes = MAX_THUMB_BYTES,
    publishPerHour = 120,
    votesPerHour = 1800,
    adminToken = '',
    defaultEnglish = false,
    englishHosts = '',
    indexableHosts = '*',
    trustProxy = false,
    generateId = randomMapId,
    asyncPublisher,
    now = () => Date.now(),
  } = options;

  const adminHash = adminToken ? sha256Hex(adminToken) : '';
  const englishRequest = siteLanguageResolver(englishHosts, { defaultEnglish });
  const isPreviewHost = hostMatcher(indexableHosts);
  const adsTxtHosts = new Set((options.adsTxtHosts || '').toLowerCase().split(',').map(host => host.trim()).filter(Boolean));
  const searchPages = discovery(store);

  function jsonResponse(data, status = 200, extraHeaders = {}) {
    const headers = new Headers(SECURITY_HEADERS);
    headers.set('Content-Type', 'application/json; charset=utf-8');
    headers.set('Cache-Control', 'no-store');
    headers.set('X-Robots-Tag', 'noindex');
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (v !== undefined && v !== null) headers.set(k, v);
    }
    return new Response(JSON.stringify(data), { status, headers });
  }

  async function allocateId() {
    for (let attempt = 0; attempt < 8; ++attempt) {
      const candidate = generateId();
      if (!(await store.mapExists(candidate))) return candidate;
    }
    throw new HttpError(503, '请重试发布地图');
  }

  async function handlePublish(request, url) {
    if (!sameOrigin(request, url)) throw new HttpError(403, '请刷新本站页面后重试');
    if (!(await rateLimit.allow('publish', publishPerHour))) {
      throw new HttpError(429, '发布太频繁，请稍后再试');
    }
    const submission = request.headers.get('x-tf3-publish-token');
    if (asyncPublisher && submission !== null) {
      if (!/^[a-fA-F0-9]{48}$/.test(submission)) throw new HttpError(400, '请求格式错误');
      const length = Number(request.headers.get('content-length'));
      if (!Number.isSafeInteger(length) || length < 8 || !request.body) throw new HttpError(400, '上传内容不完整');
      if (length > maxUploadBytes) throw new HttpError(413, '上传内容过大（上限 ' + Math.round(maxUploadBytes / 1048576) + ' MB）');
      const id = sha256Hex(submission);
      await asyncPublisher.submit(id, request.body, length, englishRequest(request));
      return jsonResponse({ id }, 202);
    }
    const body = await readLimitedBody(request, maxUploadBytes);
    const { publishMeta, payload, thumb, thumbType, stats } = await validatePublication(body, maxInflatedBytes, maxThumbBytes);
    const id = await allocateId();
    const token = randomBytes(24).toString('base64url');
    const item = publicationRecord(publishMeta, stats, payload.length, id, token, now(), englishRequest(request));

    const staged = [];
    let insertAttempted = false;
    try {
      const mapWritten = await blobs.putMap(id, payload);
      if (mapWritten === false) throw new HttpError(503, '请重试发布地图');
      staged.push('map');
      if (thumbType) {
        const thumbWritten = await blobs.putThumb(id, thumb, thumbType);
        if (thumbWritten === false) throw new HttpError(503, '请重试发布地图');
        staged.push('thumb');
      }
      insertAttempted = true;
      await store.insertMap(item);
    } catch (error) {
      let recovered = null;
      let verifiedAbsent = false;
      if (insertAttempted) {
        try {
          const existing = await store.getMap(id);
          if (
            existing
            && safeEqualHex(existing.owner_hash, item.owner_hash)
            && existing.created_at === item.created_at
            && existing.bytes === item.bytes
          ) {
            recovered = existing;
          } else {
            // Either no row exists or another publish owns this id; our insert did not commit.
            verifiedAbsent = true;
          }
        } catch (verifyError) {
          console.error(verifyError);
        }
      } else {
        // Insert was never attempted, so staged blobs belong solely to this failed request.
        verifiedAbsent = true;
      }

      if (recovered) {
        return jsonResponse({ ...publicMap(recovered, 0), ownerToken: token, url: '/m/' + id }, 201);
      }
      if (verifiedAbsent && staged.length > 0) {
        try {
          await blobs.delete(id, staged);
        } catch (cleanupError) {
          console.error(cleanupError);
        }
      }
      throw error;
    }

    return jsonResponse({ ...publicMap(item, 0), ownerToken: token, url: '/m/' + id }, 201);
  }

  async function handleBlob(request, blob, cacheControl) {
    if (!blob) throw new HttpError(404, '文件不存在');
    const headers = new Headers(SECURITY_HEADERS);
    headers.set('X-Robots-Tag', 'noindex');
    headers.set('Cache-Control', cacheControl);
    if (blob.etag) headers.set('ETag', blob.etag);

    if (etagMatches(request.headers.get('if-none-match'), blob.etag)) {
      try { await blob.cancel?.(); } catch {}
      return new Response(null, { status: 304, headers });
    }
    headers.set('Content-Type', blob.contentType || 'application/octet-stream');
    if (blob.size !== undefined && blob.size !== null) headers.set('Content-Length', String(blob.size));
    if (request.method === 'HEAD') {
      try { await blob.cancel?.(); } catch {}
      return new Response(null, { status: 200, headers });
    }
    return new Response(blob.body, { status: 200, headers });
  }

  async function handleVisit(request, url) {
    if (request.method !== 'POST') throw new HttpError(405, '此操作不可用');
    if (!sameOrigin(request, url)) throw new HttpError(403, '请求来源无效');
    if (request.headers.get('content-type') !== 'application/json') throw new HttpError(415, '请求格式错误');
    const raw = await readLimitedBody(request, 256, '上传内容过大');
    const event = parseJsonObject(raw, '请求格式错误');
    const scopes = visitScopes(event);
    if (scopes === null) throw new HttpError(400, '请求格式错误');
    if (event.map && !(await store.mapExists(event.map))) throw new HttpError(404, '地图不存在');
    const ts = now();
    const day = trafficDay(ts);
    const entries = scopes.map(scope => ({ scope, digest: trafficDigest(day, scope, event.visitor) }));
    await store.recordVisit(day, ts, entries);
    const headers = new Headers(SECURITY_HEADERS);
    headers.set('Cache-Control', 'no-store');
    headers.set('X-Robots-Tag', 'noindex');
    return new Response(null, { status: 204, headers });
  }

  async function handleApi(request, url) {
    if (url.pathname === '/api/visit') return handleVisit(request, url);
    const publication = /^\/api\/publish\/([0-9a-f]{64})$/.exec(url.pathname);
    if (asyncPublisher && publication && request.method === 'GET') {
      const token = request.headers.get('authorization')?.slice(7);
      if (!request.headers.get('authorization')?.startsWith('Bearer ') || !/^[a-fA-F0-9]{48}$/.test(token || '') ||
          !safeEqualHex(sha256Hex(token), publication[1])) throw new HttpError(404, '找不到请求的内容');
      const result = await asyncPublisher.status(publication[1]);
      if (!result) throw new HttpError(404, '找不到请求的内容');
      if (result.state === 'failed' && englishRequest(request)) {
        result.error = englishError(payloadErrorText(result.error, true));
      }
      return jsonResponse(result);
    }
    const parts = url.pathname.split('/').filter(Boolean).slice(1); // after "api"
    const method = request.method;
    if (parts[0] !== 'maps') throw new HttpError(404, '找不到请求的内容');

    if (parts.length === 1) {
      if (method === 'POST') return handlePublish(request, url);
      if (method !== 'GET') throw new HttpError(405, '此操作不可用，请刷新页面后重试');
      const who = voterOf(request, url, trustProxy);
      const limit = Math.min(60, Math.max(1, Math.trunc(Number(url.searchParams.get('limit')) || 24)));
      const offset = Math.max(0, Math.trunc(Number(url.searchParams.get('offset')) || 0));
      const sort = normalizeSort(url.searchParams.get('sort'));
      const { total, rows } = await store.listMaps(sort, limit, offset, who.id);
      return jsonResponse(
        { total, maps: rows.map(row => publicMap(row)) },
        200,
        who.cookie ? { 'Set-Cookie': who.cookie } : {},
      );
    }

    if (parts.length > 3) throw new HttpError(404, '找不到请求的内容');
    const id = parts[1];
    if (!ID_RE.test(id)) throw new HttpError(404, '地图不存在');
    const sub = parts[2];

    if (sub === 'data' && (method === 'GET' || method === 'HEAD')) {
      if (!(await store.mapExists(id))) throw new HttpError(404, '地图不存在或已被作者删除');
      return handleBlob(request, await blobs.getMap(id), 'private, no-cache');
    }
    if (sub === 'thumb' && (method === 'GET' || method === 'HEAD')) {
      if (!(await store.mapExists(id))) throw new HttpError(404, '地图不存在或已被作者删除');
      return handleBlob(request, await blobs.getThumb(id), 'public, no-cache');
    }

    const who = voterOf(request, url, trustProxy, sub === 'vote' && method === 'POST');
    const row = await store.getMap(id, who.id);
    if (!row) throw new HttpError(404, '地图不存在或已被作者删除');

    if (!sub) {
      if (method === 'GET') {
        return jsonResponse(publicMap(row), 200, who.cookie ? { 'Set-Cookie': who.cookie } : {});
      }
      if (!sameOrigin(request, url)) throw new HttpError(403, '请刷新本站页面后重试');
      if (!ownerOk(request, row, adminHash)) throw new HttpError(403, '只有发布者可以管理这张地图');
      if (method === 'PATCH') {
        const body = parseJsonObject(await readLimitedBody(request, 64 * 1024, '上传内容过大'));
        const patch = {
          title: body.title === undefined ? null : (cleanText(body.title, 60) || null),
          author: body.author === undefined ? null : cleanText(body.author, 30),
          listed: body.listed === undefined ? null : (body.listed ? 1 : 0),
        };
        const updated = await store.updateMap(id, patch, who.id);
        if (!updated) throw new HttpError(404, '地图不存在或已被作者删除');
        return jsonResponse(publicMap(updated), 200, who.cookie ? { 'Set-Cookie': who.cookie } : {});
      }
      if (method === 'DELETE') {
        await store.deleteMap(id);
        await blobs.delete(id, ['map', 'thumb']);
        await store.clearRemovedMap?.(id);
        return jsonResponse({ ok: true }, 200);
      }
      throw new HttpError(405, '此操作不可用，请刷新页面后重试');
    }

    if (sub === 'vote' && method === 'POST') {
      if (!sameOrigin(request, url)) throw new HttpError(403, '请刷新本站页面后重试');
      if (!row.listed) throw new HttpError(400, '这张地图未在社区展示，无法投票');
      if (!(await rateLimit.allow('vote', votesPerHour))) {
        throw new HttpError(429, '操作太频繁，请稍后再试');
      }
      const body = parseJsonObject(await readLimitedBody(request, 64 * 1024, '上传内容过大'));
      if (![1, 0, -1].includes(body.value)) throw new HttpError(400, '投票值无效');
      const updated = await store.castVote(id, who.id, body.value, now());
      if (!updated) throw new HttpError(404, '地图不存在或已被作者删除');
      if (!updated.listed) throw new HttpError(400, '这张地图未在社区展示，无法投票');
      return jsonResponse(publicMap(updated), 200, who.cookie ? { 'Set-Cookie': who.cookie } : {});
    }

    throw new HttpError(404, '找不到请求的内容');
  }

  async function fetch(request) {
    const url = new URL(request.url);
    const preview = isPreviewHost ? isPreviewHost(url.hostname) : false;
    try {
      if (url.pathname.startsWith('/api/')) return await handleApi(request, url);
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        throw new HttpError(405, '此操作不可用，请刷新页面后重试');
      }
      if (url.pathname === '/healthz') {
        await store.ping();
        const res = jsonResponse({ ok: true }, 200);
        return request.method === 'HEAD' ? new Response(null, { status: 200, headers: res.headers }) : res;
      }
      if (url.pathname === '/ads.txt' && adsTxtHosts.has(url.hostname) && /^pub-\d{16}$/.test(options.adsTxtPublisher || '')) {
        const headers = new Headers(SECURITY_HEADERS);
        headers.set('Content-Type', 'text/plain; charset=utf-8');
        headers.set('Cache-Control', 'no-cache');
        const record = `google.com, ${options.adsTxtPublisher}, DIRECT, f08c47fec0942fa0\n`;
        return new Response(request.method === 'HEAD' ? null : record, { headers });
      }
      if (url.pathname === '/robots.txt') {
        const headers = new Headers(SECURITY_HEADERS);
        headers.set('Content-Type', 'text/plain; charset=utf-8');
        headers.set('Cache-Control', 'no-cache');
        const body = robots(url.origin, preview);
        return new Response(request.method === 'HEAD' ? null : body, { status: 200, headers });
      }
      if (/^\/sitemap(?:-\d+)?\.xml$/.test(url.pathname) && !preview) {
        const result = await searchPages.sitemap(url.pathname, url.origin);
        if (result) {
          const headers = new Headers(SECURITY_HEADERS);
          headers.set('Content-Type', result.contentType);
          headers.set('Cache-Control', 'no-cache');
          return new Response(request.method === 'HEAD' ? null : result.body, { status: result.status, headers });
        }
      }
      if (/^\/app-shell(?:\.(?:en|zh))?\.html$/.test(url.pathname)) {
        const headers = new Headers(SECURITY_HEADERS);
        headers.set('Location', url.origin + '/');
        return new Response(null, { status: 308, headers });
      }
      if (url.pathname === '/index.html' || url.pathname === '/index.en.html') {
        url.pathname = '/';
      }
      if (url.pathname === '/' || /^\/(m\/[^/]+|local|mine|community|privacy)$/.test(url.pathname)) {
        const english = englishRequest(request);
        let shell = renderSiteContact(await assets.readHtmlShell(english, url), options.siteOperator, options.contactEmail);
        shell = renderKofiLink(shell, options.kofiEnabled, english, options.kofiHandle);
        if (options.adsenseMode === 'preview') {
          shell = shell.replace('</head>', '<meta name="tf3-community-ad" content="preview"></head>');
        }
        const rendered = await searchPages.page(url, shell, url.origin, english);
        const body = asyncPublisher
          ? rendered.body.replace('</head>', '<meta name="tf3-async-publish" content="1"></head>')
          : rendered.body;
        const headers = new Headers(SECURITY_HEADERS);
        headers.set('Content-Type', rendered.contentType);
        headers.set('Cache-Control', 'no-cache');
        headers.set('Vary', 'Cookie');
        if (rendered.noindex || preview) headers.set('X-Robots-Tag', 'noindex');
        return new Response(request.method === 'HEAD' ? null : body, { status: rendered.status, headers });
      }
      const staticRes = await assets.serveStatic(request, url);
      if (staticRes && staticRes.status !== 404) return staticRes;
      throw new HttpError(404, '页面不存在');
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) console.error(err);
      const rawMessage = status === 500 ? '服务器内部错误' : err.message;
      const localized = englishRequest(request)
        ? englishError(payloadErrorText(rawMessage, true))
        : rawMessage;
      const res = jsonResponse({ error: localized }, status);
      return request.method === 'HEAD' ? new Response(null, { status, headers: res.headers }) : res;
    }
  }

  return { fetch };
}
