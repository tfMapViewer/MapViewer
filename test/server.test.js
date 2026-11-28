import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { encodeMap, decodeMap } from '../dist/node/shared/mapdata.js';

let base, server, dir;

function fakeMap(rails) {
  const w = 64, h = 96, pixels = new Uint8Array(w * h).map((_, i) => (i % w) > 20 ? 30 : 0);
  const edges = Array.from({ length: rails + 3 }, (_, i) => [i < rails ? 1 : 0, i, i * 2, i + 10, i * 2 + 10, 3, 4, 5, 6, 0]);
  return {
    sourceSha256: 'ab'.repeat(32), version: 604, date: '1938-10-03', warnings: [],
    terrain: { pixels, w, h, left: -256, top: 512 },
    edges,
    cities: [{ name: '海拉尔', x: -613.9, y: -930.5, buildings: 852, population: 2025 }, { name: '信阳', x: 5.9, y: 1484.6, buildings: 423 }],
    fac: [
      { path: 'industries/farm/farm.con', x: 10, y: 20, axes: [1, 0, 0, 1], slots: [], name: '晋城 作物农场' },
      { path: 'stations/rail/modular_station.con', x: 30, y: 40, axes: [0, 1, -1, 0], slots: [[7400000, 'platform_passenger.module']] },
    ],
  };
}
async function publish(map, meta) {
  const payload = await encodeMap(map, { sourceName: meta.sourceName });
  const m = new TextEncoder().encode(JSON.stringify(meta));
  const thumb = Buffer.from('UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAUAmJaQAA3AA/v02aAA=', 'base64'); // 1 × 1 WebP cover
  const u32 = n => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };
  return fetch(base + '/api/maps', { method: 'POST', body: new Blob([u32(m.length), m, u32(thumb.length), thumb, payload]) });
}
const json = (path, opts = {}) => fetch(base + path, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers }, body: opts.body && JSON.stringify(opts.body) });

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tf3-test-'));
  process.env.DATA_DIR = dir;
  process.env.ENGLISH_HOSTS = 'localhost';
  ({ server } = await import('../server/server.js'));
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(async () => { server.close(); await rm(dir, { recursive: true, force: true }); });

test('payload round-trips', async () => {
  const map = fakeMap(5);
  map.fac[0].plots = [[0, 1, 2, 3, 4, -8, 6], [1, 9.125, 0, 13, 0, 13, 4, 9, 4]];
  map.fac[0].plotSurfaces = { 1: 'crop' };
  map.roadNodes = [12, 13, 13, 14, 15, 16];
  map.townBlocks = [[10, 20, 3, 4, -8, 6]];
  map.edges[2].push('standard.lua', 'stone.lua', 20, 21);
  map.crossings = [['era_b_ru.lua', 25.5, -10]];
  const back = await decodeMap(await encodeMap(map, { sourceName: 'a.sav' }));
  assert.equal(back.sourceSha256, map.sourceSha256);
  assert.deepEqual(back.townBlocks, map.townBlocks);
  assert.deepEqual(back.roadNodes, map.roadNodes);
  assert.deepEqual(back.fac[0].plots, map.fac[0].plots);
  assert.deepEqual(back.fac[0].plotSurfaces, map.fac[0].plotSurfaces);
  assert.equal(back.edges.length, 8);
  assert.deepEqual(back.edges[1], [1, 1, 2, 11, 12, 3, 4, 5, 6, 0, '']);
  assert.deepEqual(back.edges[2], map.edges[2]);
  assert.deepEqual(back.crossings, map.crossings);
  assert.deepEqual(back.cities, map.cities);
  assert.equal(back.fac[0].name, '晋城 作物农场');
  assert.deepEqual([...back.terrain.pixels], [...map.terrain.pixels]);
});

test('same file name publishes to separate links that survive and do not overwrite', async () => {
  const a = await (await publish(fakeMap(4787), { title: '', sourceName: '1111_industry_4.sav' })).json();
  const b = await (await publish({ ...fakeMap(668), version: 605 }, { title: '', sourceName: '1111_industry_4.sav' })).json();
  assert.ok(a.id && b.id && a.id !== b.id);
  const cover = await fetch(base + '/api/maps/' + a.id + '/thumb');
  assert.equal(cover.headers.get('content-type'), 'image/webp');
  assert.equal(a.title, '1111_industry_4');
  assert.equal(a.stats.sourceSha256, 'ab'.repeat(32));
  assert.equal(a.stats.rail, 4787);
  assert.equal(b.stats.rail, 668);
  assert.equal(b.stats.game, 605);
  // a fresh client (no cookies) can read both
  const da = await decodeMap(new Uint8Array(await (await fetch(`${base}/api/maps/${a.id}/data`)).arrayBuffer()));
  const db = await decodeMap(new Uint8Array(await (await fetch(`${base}/api/maps/${b.id}/data`)).arrayBuffer()));
  assert.equal(da.edges.filter(e => e[0]).length, 4787);
  assert.equal(db.edges.filter(e => e[0]).length, 668);
  assert.equal(da.cities.length, 2);
  const page = await fetch(`${base}/m/${a.id}`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /og:title/);
  assert.equal((await fetch(`${base}/m/zzzzzzzzzz`)).status, 404);
  assert.equal((await fetch(`${base}/api/maps/zzzzzzzzzz`)).status, 404);
});

test('votes: one per voter, toggle, leaderboard order', async () => {
  const a = await (await publish(fakeMap(1), { title: 'A', sourceName: 'a.sav' })).json();
  const b = await (await publish(fakeMap(1), { title: 'B', sourceName: 'b.sav' })).json();
  const voters = ['tf3v=voter_one_aaaaaaaaaaaaaaaa', 'tf3v=voter_two_bbbbbbbbbbbbbbbb'];
  for (const cookie of voters) assert.equal((await json(`/api/maps/${b.id}/vote`, { method: 'POST', body: { value: 1 }, headers: { cookie } })).status, 200);
  let r = await (await json(`/api/maps/${b.id}/vote`, { method: 'POST', body: { value: 1 }, headers: { cookie: voters[0] } })).json();
  assert.equal(r.up, 2, 'repeat vote does not double count');
  r = await (await json(`/api/maps/${a.id}/vote`, { method: 'POST', body: { value: -1 }, headers: { cookie: voters[0] } })).json();
  assert.deepEqual([r.up, r.down, r.myVote], [0, 1, -1]);
  r = await (await json(`/api/maps/${a.id}/vote`, { method: 'POST', body: { value: 0 }, headers: { cookie: voters[0] } })).json();
  assert.deepEqual([r.up, r.down, r.myVote], [0, 0, 0]);
  const top = await (await fetch(base + '/api/maps?sort=top')).json();
  assert.equal(top.maps[0].id, b.id);
  assert.equal((await json(`/api/maps/${a.id}/vote`, { method: 'POST', body: { value: 5 } })).status, 400);
  assert.equal((await json(`/api/maps/${a.id}/vote`, { method: 'POST', body: { value: 1 }, headers: { origin: 'https://evil.example' } })).status, 403);
});

test('community defaults to newest even for legacy recommended requests', async () => {
  const first = await (await publish(fakeMap(1), { title: 'Most downloaded' })).json();
  const second = await (await publish(fakeMap(1), { title: 'Player submission' })).json();
  const db = new DatabaseSync(join(dir, 'app.db'));
  try {
    const insert = db.prepare('INSERT INTO map_modio_downloads (map_id, downloads) VALUES (?, ?)');
    insert.run(first.id, 100);
    db.prepare('UPDATE maps SET created_at = 1 WHERE id = ?').run(first.id);
  } finally { db.close(); }
  await json(`/api/maps/${second.id}/vote`, { method: 'POST', body: { value: 1 } });
  for (const query of ['', '?sort=new', '?sort=recommended']) {
    const { maps } = await (await fetch(base + '/api/maps' + query)).json();
    assert.equal(maps[0].id, second.id);
    assert.equal(maps.at(-1).id, first.id);
  }
  const { maps } = await (await fetch(base + '/api/maps?sort=top')).json();
  assert.ok(maps.findIndex(m => m.id === second.id) < maps.findIndex(m => m.id === first.id));
});

test('only the owner can unlist or delete', async () => {
  const m = await (await publish(fakeMap(1), { title: '城<& $&', author: '测试作者', sourceName: 'private-source.sav' })).json();
  const pageUrl = base + '/m/' + m.id;
  const discoverable = async listed => {
    for (const origin of [base, base.replace('127.0.0.1', 'localhost')]) {
      const board = await (await fetch(origin + '/community')).text();
      const xml = await (await fetch(origin + '/sitemap.xml')).text();
      assert.equal(board.includes('href="/m/' + m.id + '"'), listed);
      assert.equal(xml.includes('<loc>' + origin + '/m/' + m.id + '</loc>'), listed);
      for (const body of [board, xml]) {
        assert.ok(!body.includes(m.ownerToken) && !body.includes('private-source.sav'));
      }
      const robots = await (await fetch(origin + '/robots.txt')).text();
      assert.ok(robots.includes('Sitemap: ' + origin + '/sitemap.xml'));
      const response = await fetch(origin + '/m/' + m.id);
      const body = await response.text();
      if (listed) {
        assert.ok(body.includes('rel="canonical" href="' + origin + '/m/' + m.id + '"'));
      } else {
        assert.equal(response.headers.get('x-robots-tag'), 'noindex');
        assert.doesNotMatch(body, /测试作者|og:image|rel="canonical"/);
      }
    }
  };
  await discoverable(true);
  const publicPage = await fetch(pageUrl + '?tracking=1', { headers: { 'x-forwarded-host': 'bogus.invalid' } });
  const html = await publicPage.text();
  assert.ok(html.includes('<link rel="canonical" href="' + base + '/m/' + m.id + '">'));
  assert.ok(html.includes('城&lt;&amp; $&amp;') && !html.includes('bogus.invalid'));
  assert.equal((await json(`/api/maps/${m.id}`, { method: 'DELETE', headers: { authorization: 'Bearer wrong' } })).status, 403);
  const p = await (await json(`/api/maps/${m.id}`, { method: 'PATCH', body: { listed: false }, headers: { authorization: 'Bearer ' + m.ownerToken } })).json();
  assert.equal(p.listed, false);
  await discoverable(false);
  const unlisted = await fetch(pageUrl);
  assert.equal(unlisted.status, 200);
  assert.equal(unlisted.headers.get('x-robots-tag'), 'noindex');
  assert.doesNotMatch(await unlisted.text(), /测试作者|og:image|rel="canonical"/);
  for (const suffix of ['', '/data', '/thumb']) {
    const resource = await fetch(base + '/api/maps/' + m.id + suffix);
    assert.equal(resource.headers.get('x-robots-tag'), 'noindex');
  }
  const list = await (await fetch(base + '/api/maps?sort=new')).json();
  assert.ok(!list.maps.some(x => x.id === m.id), 'unlisted map leaves the leaderboard');
  assert.equal((await fetch(`${base}/api/maps/${m.id}`)).status, 200, 'unlisted map still opens by link');
  assert.equal((await json(`/api/maps/${m.id}/vote`, { method: 'POST', body: { value: 1 } })).status, 400);
  assert.equal((await json(`/api/maps/${m.id}`, { method: 'DELETE', headers: { authorization: 'Bearer ' + m.ownerToken } })).status, 200);
  await discoverable(false);
  assert.equal((await fetch(pageUrl)).status, 404);
  assert.equal((await fetch(`${base}/api/maps/${m.id}/thumb`)).status, 404);
  assert.equal((await fetch(`${base}/api/maps/${m.id}`)).status, 404);
  assert.equal((await fetch(`${base}/api/maps/${m.id}/data`)).status, 404);
});

test('rejects corrupt or unsupported payloads', async () => {
  const u32 = n => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };
  const meta = new TextEncoder().encode('{}');
  let r = await fetch(base + '/api/maps', { method: 'POST', body: new Blob([u32(meta.length), meta, u32(0), new Uint8Array([1, 2, 3, 4])]) });
  assert.equal(r.status, 400);
  r = await publish({ ...fakeMap(1), version: 590 }, { sourceName: 'x.sav' });
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error, '查看器暂不支持这份存档，请选择其他存档。');
});

test('publishing requires a fingerprint in the payload, older maps still open', async () => {
  const map = fakeMap(1);
  delete map.sourceSha256;
  assert.equal((await decodeMap(await encodeMap(map))).sourceSha256, undefined);
  const meta = { sourceName: 'old.sav', sourceSha256: 'ab'.repeat(32) };
  assert.equal((await publish(map, meta)).status, 400);
  for (const invalid of ['bad', ['ab'.repeat(32)]]) {
    assert.equal((await publish({ ...map, sourceSha256: invalid }, meta)).status, 400);
  }
});

test('stable SVG URLs have a bounded freshness lifetime and support weak conditional requests', async () => {
  const url = base + '/assets/landscape/svg/lighthouse.svg';
  const first = await fetch(url);
  assert.equal(first.status, 200);
  const etag = first.headers.get('etag');
  assert.match(etag, /^W\//);
  assert.equal(first.headers.get('cache-control'), 'public, max-age=3600');
  const hit = await fetch(url, { headers: { 'If-None-Match': '"old", ' + etag.slice(2) } });
  assert.equal(hit.status, 304);
  assert.equal(await hit.text(), '');
  assert.equal((await fetch(url, { headers: { 'If-None-Match': '"obsolete"' } })).status, 200);
});

test('hashed client bundles are served with immutable cache headers when built', async () => {
  const html = await (await fetch(base + '/')).text();
  const match = html.match(/src="(\/bundle\/[^"]+\.js)"/);
  if (!match) return;
  const res = await fetch(base + match[1]);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.match(res.headers.get('content-type') || '', /javascript/);
});

test('anonymous page and map visits are validated and counted separately', async () => {
  const { id } = await (await publish(fakeMap(2), { title:'Visit test', sourceName:'visit.sav' })).json();
  const post = (map, headers = {}) => json('/api/visit', { method:'POST', body:{visitor:'f'.repeat(32),map}, headers });
  assert.equal((await post('')).status, 204);
  assert.equal((await post(id)).status, 204);
  assert.equal((await post(id)).status, 204);
  assert.equal((await post('bad')).status, 400);
  assert.equal((await post('0000000000')).status, 404);
  assert.equal((await post('', { Origin:'https://other.invalid' })).status, 403);
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(dir,'app.db'),{ readOnly:true });
  assert.deepEqual(Object.values(db.prepare('SELECT visitors,views FROM traffic_daily WHERE map_id=?').get(id)), [1,2]);
  db.close();
});

test('typed analytics accept only event-specific fields; local opens deduplicate independently', async () => {
  const visitor = '9'.repeat(32);
  const post = event => json('/api/visit', { method: 'POST', body: { visitor, ...event } });
  const { id } = await (await publish(fakeMap(1), { title: 'Analytics test', sourceName: 'test.sav' })).json();
  const first = 'ab'.repeat(32), second = 'cd'.repeat(32);
  for (const event of [
    { type: 'local_open', filename: 'x.sav' }, { type: 'local_open', map: id, sourceSha256: first },
    { type: 'local_open', sourceSha256: 'abc' }, { type: 'shared_open' }, { type: 'shared_open', map: id, sourceSha256: first },
    { type: 'community_open', map: id }, { type: 'community_open', sourceSha256: first },
    { type: 'page_view', map: id }, { type: 'page_view', sourceSha256: first }, { type: 'other' },
    { map: id, sourceSha256: first },
  ]) assert.equal((await post(event)).status, 400);

  const db = new DatabaseSync(join(dir, 'app.db'), { readOnly: true });
  const get = db.prepare('SELECT visitors,views FROM traffic_daily WHERE map_id=?');
  const stats = scope => Object.values(get.get(scope) || { visitors: 0, views: 0 });
  const [visitors, views] = stats('');
  for (const event of [
    { type: 'page_view' }, { type: 'community_open' }, { type: 'community_open' }, { type: 'shared_open', map: id },
    { type: 'local_open' }, { type: 'local_open', sourceSha256: first }, { type: 'local_open', sourceSha256: first },
    { type: 'local_open', sourceSha256: second }, { type: 'local_open', sourceSha256: first, visitor: '8'.repeat(32) },
  ]) assert.equal((await post(event)).status, 204);
  assert.deepEqual(stats(''), [visitors + 1, views + 3]);
  assert.deepEqual(stats('@community'), [1, 2]);
  assert.deepEqual(stats(id), [1, 1]);
  assert.deepEqual(stats('@local_open'), [2, 5]);
  assert.deepEqual(stats('@sav:' + first), [2, 3]);
  assert.deepEqual(stats('@sav:' + second), [1, 1]);
  db.close();
});

test('crawl instructions allow private pages to return noindex', async () => {
  const robots = await (await fetch(base + '/robots.txt')).text();
  assert.ok(robots.includes('Sitemap: ' + base + '/sitemap.xml'));
  for (const path of ['/local', '/mine']) {
    const response = await fetch(base + path, { method: 'HEAD' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-robots-tag'), 'noindex');
  }
  assert.equal((await fetch(base + '/m/bad')).status, 404);
});

test('HTML pagination reaches older listed maps and excludes link-only maps', async () => {
  const db = new DatabaseSync(join(dir, 'app.db'));
  try {
    const insert = db.prepare('INSERT INTO maps (id, title, owner_hash, listed, created_at, bytes, stats) VALUES (?, ?, ?, ?, ?, 0, ?)');
    for (let i = 0; i < 26; ++i) {
      insert.run('Page' + String(i).padStart(6, '0'), '分页地图 ' + i, '', Number(i !== 25), Date.now() + i + 1000, '{}');
    }
    const first = await (await fetch(base + '/community')).text();
    assert.ok(first.includes('href="/community?page=2"') && first.includes('href="/m/Page000024"'));
    assert.ok(!first.includes('Page000025') && !first.includes('Page000000'));
    const next = await (await fetch(base + '/community?page=2')).text();
    assert.ok(next.includes('href="/m/Page000000"') && !next.includes('Page000025'));
    assert.ok(next.includes('rel="canonical" href="' + base + '/community?page=2"'));
    assert.equal((await fetch(base + '/community?page=99999')).status, 404);
  } finally {
    db.prepare("DELETE FROM maps WHERE id GLOB 'Page[0-9][0-9][0-9][0-9][0-9][0-9]'").run();
    db.close();
  }
});

test('the parse worker has the same CSP in cached and uncached responses for every fetch destination', async () => {
  const assets = await readdir(new URL('../dist/client/bundle/',import.meta.url));
  const entry = assets.find(file => /^save-parser-worker-[\w-]+\.js$/.test(file));
  assert.ok(entry);
  const url = base+'/bundle/'+entry;
  for (const order of [['worker','script',undefined],[undefined,'script','worker']]) {
    let etag, policy;
    for (const dest of order) {
      const headers = dest ? {'Sec-Fetch-Dest': dest} : {};
      const res = await fetch(url,{headers});
      assert.equal(res.status,200);
      assert.match(res.headers.get('cache-control'),/immutable/);
      const current = res.headers.get('content-security-policy');
      assert.match(current,/'wasm-unsafe-eval'/);
      assert.doesNotMatch(current,/'unsafe-eval'/);
      policy ??= current;
      etag ??= res.headers.get('etag');
      assert.equal(current,policy);
      const cached = await fetch(url,{headers:{...headers,'If-None-Match':etag}});
      assert.equal(cached.status,304);
      assert.equal(cached.headers.get('content-security-policy'),policy);
    }
  }
  const replayEntry = assets.find(file => /^routing-replay-worker-[\w-]+\.js$/.test(file));
  assert.ok(replayEntry);
  const replay = await fetch(base+'/bundle/'+replayEntry);
  assert.match(replay.headers.get('content-security-policy'), /'wasm-unsafe-eval'/);
  for (const path of ['/', '/bundle/'+assets.find(f=>f.startsWith('worker-benchmark-'))]) {
    const res = await fetch(base+path);
    assert.doesNotMatch(res.headers.get('content-security-policy'),/unsafe-eval/);
  }
});

test('sitemap indexes and shards keep the requesting host', async () => {
  const db = new DatabaseSync(join(dir, 'app.db'));
  try {
    db.exec(`WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM nums WHERE n<40001)
      INSERT INTO maps (id, title, owner_hash, created_at, bytes, stats)
      SELECT printf('Shard%05d', n), '', '', 1, 0, '{}' FROM nums`);
    for (const origin of [base, base.replace('127.0.0.1', 'localhost')]) {
      const index = await (await fetch(origin + '/sitemap.xml')).text();
      assert.ok(index.includes('<sitemapindex'));
      for (const n of [1, 2]) assert.ok(index.includes('<loc>' + origin + '/sitemap-' + n + '.xml</loc>'));
      const last = await (await fetch(origin + '/sitemap-2.xml')).text();
      const locations = Array.from(last.matchAll(/<loc>([^<]+)<\/loc>/g), m => m[1]);
      assert.ok(locations.length && locations.every(url => url.startsWith(origin + '/m/')));
      assert.equal((await fetch(origin + '/sitemap-3.xml')).status, 404);
    }
  } finally {
    db.exec("DELETE FROM maps WHERE id GLOB 'Shard[0-9][0-9][0-9][0-9][0-9]'");
    db.close();
  }
});
