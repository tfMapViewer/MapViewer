// Resolve TF3 profile links through the official API. The browser only receives the archive.
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const GAME = 10640;
const MAX_ARCHIVE = 1024 ** 3;
const PREVIEW_UNAVAILABLE = 'Mod Hub 链接预览暂时不可用。你可以下载存档，再从本地打开。';
const fail = (status, message) => Object.assign(new Error(message), { status });

export function modSlug(link) {
  let url;
  try { url = new URL(link); } catch {}
  const path = url?.pathname.match(/^\/g\/transportfever3\/m\/([a-z0-9][a-z0-9_-]{0,149})\/?$/i);
  if (!path || url.protocol !== 'https:' || url.username || url.password || url.port ||
      !['mod.io', 'www.mod.io'].includes(url.hostname)) throw fail(400, '请粘贴《狂热运输3》Mod Hub 存档详情页的 HTTPS 链接。');
  return path[1].toLowerCase();
}

function downloadURL(value, base) {
  let url;
  try { url = new URL(value, base); } catch {}
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
      !/(^|\.)(mod\.io|modapi\.io|modcdn\.io)$/.test(url.hostname)) throw fail(502, 'Mod Hub 返回了不支持的下载地址。');
  return url;
}

function upstreamError(status, isDownload) {
  if (status === 401 || status === 403) return fail(isDownload ? 403 : 503, isDownload
    ? 'Mod Hub 未授权下载此文件，可在游戏中下载后打开本地存档。'
    : PREVIEW_UNAVAILABLE);
  if (status === 404 || status === 410) return fail(404, '这份 Mod Hub 存档不存在或已下架。');
  if (status === 429) return fail(429, 'Mod Hub 请求过于频繁，请稍后再试。');
  return fail(502, 'Mod Hub 暂时无法访问，请稍后重试。');
}

export async function fetchArchive(link, { key, host = 'g-10640.modapi.io', signal, request = fetch }) {
  const slug = modSlug(link);
  if (!key || !/^[A-Za-z0-9_-]{1,128}$/.test(key)) throw fail(503, PREVIEW_UNAVAILABLE);
  if (!/^(?:[ug]-\d+\.modapi\.io|api\.mod\.io)$/.test(host)) throw fail(503, PREVIEW_UNAVAILABLE);
  const url = new URL('/v1/games/' + GAME + '/mods', 'https://' + host);
  url.search = new URLSearchParams({ name_id: slug, _limit: 1, api_key: key });
  const response = await request(url, { signal, redirect: 'error', headers: { Accept: 'application/json', 'User-Agent': 'tf3-map-share/1.0' } });
  if (!response.ok) { await response.body?.cancel(); throw upstreamError(response.status, false); }
  const { data } = await response.json();
  const mod = data?.find(m => m.game_id === GAME && m.name_id === slug);
  if (!mod) throw fail(404, '找不到这份公开的《狂热运输3》Mod Hub 内容。');
  const tags = mod.tags?.map(t => t.name.toLowerCase()) || [];
  if (!tags.some(t => t === 'savegame' || t === 'map')) throw fail(422, '此链接是模组，请选择 Savegame 或 Map 类别的作品。');
  const file = mod.modfile;
  if (!file?.download?.binary_url) throw fail(403, '此作品没有可供网页下载的公开版本。');
  if (file.filesize > MAX_ARCHIVE) throw fail(413, '存档包超过 1 GiB，请下载后在本地打开。');
  let location = downloadURL(file.download.binary_url);
  for (let i = 0; i < 6; i++) {
    const result = await request(location, { signal, redirect: 'manual' });
    if ([301,302,303,307,308].includes(result.status)) {
      await result.body?.cancel();
      const next = result.headers.get('location');
      if (!next) break;
      location = downloadURL(next, location);
      continue;
    }
    if (!result.ok) { await result.body?.cancel(); throw upstreamError(result.status, true); }
    const size = Number(result.headers.get('content-length')) || file.filesize || 0;
    if (size > MAX_ARCHIVE) { await result.body?.cancel(); throw fail(413, '存档包超过 1 GiB，请下载后在本地打开。'); }
    if (!result.body) throw fail(502, 'Mod Hub 的下载文件为空。');
    return { body: result.body, name: file.filename || slug + '.zip', size };
  }
  throw fail(502, 'Mod Hub 下载重定向异常。');
}

export async function previewMod(req, res, url) {
  if (req.method !== 'GET') throw fail(405, '此操作不可用，请刷新页面后重试');
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once('close', abort);
  try {
    const { body, name, size } = await fetchArchive(url.searchParams.get('url'), {
      key: process.env.MODIO_API_KEY, host: process.env.MODIO_API_HOST || undefined,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(600_000)]),
    });
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store',
      'X-Modhub-Name': encodeURIComponent(name), 'X-Modhub-Size': String(size) });
    let total = 0;
    await pipeline(Readable.fromWeb(body), new Transform({ transform(chunk, _, done) {
      total += chunk.length;
      if (total > MAX_ARCHIVE) done(fail(413, '存档包超过 1 GiB'));
      else done(null, chunk);
    }}), res, { signal: controller.signal });
  } catch (err) {
    if (controller.signal.aborted) return;
    if (err.status) throw err;
    throw fail(502, '连接 Mod Hub 失败，请稍后再试。');
  } finally { res.off('close', abort); }
}
