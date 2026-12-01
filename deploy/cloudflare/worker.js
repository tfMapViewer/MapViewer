// Thin Cloudflare Worker adapter for the shared Fetch application core.
// Uses D1 for metadata/votes/traffic/rate-limits, R2 for map & thumbnail blobs,
// Static Assets for bundles/artwork/HTML shells, and scheduled() for deferred R2 cleanup.
import { createApp } from '../../server/app.js';
import { normalizeSort, SQL } from '../../server/sql.js';
import { createAsyncPublisher, mapInsertStatement, PublicationQueue } from './publication.js';
export { PublicationQueue };

const mapKey = id => 'maps/' + id + '.tf3map';
const thumbKey = id => 'maps/' + id + '.webp';

export function createD1Store(db) {
  return {
    async ping() {
      await db.prepare(SQL.PING).first();
    },
    async mapExists(id) {
      return Boolean(await db.prepare(SQL.MAP_EXISTS).bind(id).first());
    },
    async getMap(id, voter = '') {
      return (await db.prepare(SQL.GET_MAP_WITH_VOTE).bind(voter, id).first()) ?? null;
    },
    async getMapDiscovery(id) {
      return (await db.prepare(SQL.GET_MAP_DISCOVERY).bind(id).first()) ?? null;
    },
    async insertMap(item) {
      await mapInsertStatement(db, item).run();
    },
    async updateMap(id, patch, voter = '') {
      const [updated, vote] = await db.batch([
        db.prepare(SQL.UPDATE_MAP).bind(patch.title, patch.author, patch.listed, id),
        db.prepare('SELECT value FROM votes WHERE map_id = ? AND voter = ?').bind(id, voter),
      ]);
      const row = updated.results[0];
      if (!row) return null;
      return { ...row, my_vote: vote.results[0]?.value ?? 0 };
    },
    async deleteMap(id) {
      await db.batch([
        db.prepare('INSERT OR IGNORE INTO removed_maps VALUES (?)').bind(id),
        db.prepare(SQL.DELETE_MAP).bind(id),
      ]);
    },
    async clearRemovedMap(id) {
      await db.prepare('DELETE FROM removed_maps WHERE id = ?').bind(id).run();
    },
    async listMaps(sort, limit, offset, voter) {
      const [total, page] = await db.batch([
        db.prepare(SQL.COUNT_LISTED),
        db.prepare(SQL.listMaps(sort)).bind(voter, limit, offset),
      ]);
      return {
        total: total.results[0].n,
        rows: page.results,
      };
    },
    async countListed() {
      const row = await db.prepare(SQL.COUNT_LISTED).first();
      return row?.n ?? 0;
    },
    async listSitemapIds(limit, offset) {
      const res = await db.prepare(SQL.LIST_SITEMAP_IDS).bind(limit, offset).all();
      return res.results.map(r => r.id);
    },
    async listPageSummaries(sort, limit, offset) {
      const res = await db.prepare(SQL.listPageSummaries(normalizeSort(sort))).bind(limit, offset).all();
      return res.results;
    },
    async castVote(id, voter, value, now) {
      const change = value === 0
        ? db.prepare(SQL.DELETE_VOTE_IF_LISTED).bind(id, voter, id)
        : db.prepare(SQL.UPSERT_VOTE_IF_LISTED).bind(voter, value, now, id);
      const [, , updated] = await db.batch([
        change,
        db.prepare(SQL.TALLY_MAP_VOTES).bind(id),
        db.prepare(SQL.GET_MAP_WITH_VOTE).bind(voter, id),
      ]);
      return updated.results[0] ?? null;
    },
    async recordVisit(day, now, entries) {
      const statements = [db.prepare(SQL.CLEAR_OLD_TRAFFIC_SEEN).bind(day)];
      for (const { scope, digest } of entries) {
        statements.push(db.prepare(SQL.INSERT_TRAFFIC_SEEN).bind(day, scope, digest));
        statements.push(db.prepare(SQL.UPSERT_TRAFFIC_DAILY_TRIGGERED).bind(day, scope, now));
      }
      await db.batch(statements);
    },
  };
}

export function createR2Blobs(bucket) {
  const putOpts = contentType => ({
    onlyIf: { etagDoesNotMatch: '*' },
    httpMetadata: { contentType },
  });

  async function readObject(key, fallbackType) {
    const obj = await bucket.get(key);
    if (!obj) return null;
    return {
      body: obj.body,
      size: obj.size,
      etag: obj.httpEtag,
      contentType: obj.httpMetadata?.contentType || fallbackType,
      cancel: () => obj.body.cancel(),
    };
  }

  return {
    async putMap(id, payload) {
      return Boolean(await bucket.put(mapKey(id), payload, putOpts('application/octet-stream')));
    },
    async putThumb(id, thumb, contentType) {
      return Boolean(await bucket.put(thumbKey(id), thumb, putOpts(contentType)));
    },
    getMap(id) {
      return readObject(mapKey(id), 'application/octet-stream');
    },
    getThumb(id) {
      return readObject(thumbKey(id), 'application/octet-stream');
    },
    async delete(id, kinds = ['map', 'thumb']) {
      const keys = [];
      if (kinds.includes('map')) keys.push(mapKey(id));
      if (kinds.includes('thumb')) keys.push(thumbKey(id));
      if (keys.length) await bucket.delete(keys);
    },
  };
}

function clearExpiredRateLimits(db, now) {
  return db.prepare('DELETE FROM rate_limits WHERE expires_at <= ?').bind(now);
}

export function createD1RateLimiter(db) {
  return {
    async allow(kind, perHour) {
      const now = Date.now();
      const [, usage] = await db.batch([
        clearExpiredRateLimits(db, now),
        db.prepare(`INSERT INTO rate_limits VALUES (?, 1, ?)
          ON CONFLICT(key) DO UPDATE SET n = n + 1 RETURNING n`).bind(kind, now + 3600_000),
      ]);
      return usage.results[0].n <= perHour;
    },
  };
}

export function createWorkerAssets(assetsBinding) {
  return {
    async readHtmlShell(english, url) {
      const candidates = english
        ? ['/app-shell.en.html', '/app-shell.html']
        : ['/app-shell.zh.html', '/app-shell.en.html', '/app-shell.html'];
      for (const path of candidates) {
        const res = await assetsBinding.fetch(new Request(url.origin + path));
        if (res.ok) return await res.text();
      }
      throw new Error('Application HTML shell unavailable');
    },
    serveStatic(request) {
      return assetsBinding.fetch(request);
    },
  };
}

export function createWorkerApp(env, overrides = {}) {
  const defaultEnglish = env.DEFAULT_LANGUAGE ? env.DEFAULT_LANGUAGE.toLowerCase() === 'en' : true;
  const maxUploadMb = Number(env.MAX_UPLOAD_MB || 16);
  const maxInflatedMb = Number(env.MAX_INFLATED_MB || 32);
  const store = overrides.store || createD1Store(env.DB);
  const blobs = overrides.blobs || createR2Blobs(env.MAPS);
  const rateLimit = overrides.rateLimit || createD1RateLimiter(env.DB);
  const assets = overrides.assets || createWorkerAssets(env.ASSETS);

  return createApp({
    store,
    blobs,
    rateLimit,
    assets,
    maxUploadBytes: maxUploadMb * 1048576,
    maxInflatedBytes: maxInflatedMb * 1048576,
    asyncPublisher: env.PUBLISH_QUEUE && createAsyncPublisher(env.MAPS, env.PUBLISH_QUEUE),
    publishPerHour: env.PUBLISH_PER_HOUR ? Number(env.PUBLISH_PER_HOUR) : undefined,
    votesPerHour: env.VOTES_PER_HOUR ? Number(env.VOTES_PER_HOUR) : undefined,
    adminToken: env.ADMIN_TOKEN || '',
    defaultEnglish,
    adsenseMode: env.ADSENSE_MODE,
    kofiEnabled: env.KOFI_ENABLED === '1',
    kofiHandle: env.KOFI_HANDLE,
    adsTxtPublisher: env.ADSENSE_PUBLISHER_ID,
    adsTxtHosts: env.ADSENSE_ADS_TXT_HOSTS,
    siteOperator: env.SITE_OPERATOR,
    contactEmail: env.SITE_CONTACT_EMAIL,
    englishHosts: env.ENGLISH_HOSTS || '',
    indexableHosts: env.INDEXABLE_HOSTS ?? 'preview.invalid',
    trustProxy: false,
    ...overrides.appOptions,
  });
}

async function cleanRemovedMaps(env) {
  const blobs = createR2Blobs(env.MAPS);
  const store = createD1Store(env.DB);
  const pending = await env.DB.prepare('SELECT id FROM removed_maps LIMIT 25').all();
  for (const { id } of pending.results) {
    await blobs.delete(id, ['map', 'thumb']);
    await store.clearRemovedMap(id);
  }
}

export default {
  async fetch(request, env) {
    return createWorkerApp(env).fetch(request);
  },
  async scheduled(_controller, env) {
    const tasks = [
      ['removed map cleanup', () => cleanRemovedMaps(env)],
      ['expired rate limit cleanup', () => clearExpiredRateLimits(env.DB, Date.now()).run()],
    ];
    if (env.PUBLISH_QUEUE) tasks.push(['publication queue wake', () => env.PUBLISH_QUEUE.getByName('map-publications').wake()]);
    const results = await Promise.allSettled(tasks.map(async ([, run]) => run()));
    for (const [i, result] of results.entries()) {
      if (result.status === 'rejected') console.error(tasks[i][0], result.reason);
    }
  },
};
