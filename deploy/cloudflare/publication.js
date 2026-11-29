// One Durable Object processes one validation per alarm to cap memory use.
import { DurableObject } from 'cloudflare:workers';
import { randomBytes } from 'node:crypto';
import {
  HttpError, publicMap, publicationRecord, randomMapId, validatePublicationStream,
} from '../../server/app.js';
import { SQL } from '../../server/sql.js';

const MIB = 1048576;
const RETENTION = 7 * 86400000;
const MAX_QUEUED = 24;
const MAX_ATTEMPTS = 3;
const DEFAULT_INFLATED_MIB = 96;
const expiredPublication = { state: 'failed', status: 410, error: '发布任务已过期。' };
const pendingKey = id => 'pending-publications/' + id;
const keysFor = id => ['maps/' + id + '.tf3map', 'maps/' + id + '.webp'];

export function createAsyncPublisher(bucket, queue) {
  const jobs = queue.getByName('map-publications');
  return {
    async submit(id, stream, length, english) {
      const existing = await jobs.status(id);
      if (existing) {
        await stream.cancel();
        if (existing.status === 410) throw new HttpError(410, existing.error);
        return;
      }
      // The incoming HTTP stream has a known length. R2 streams it without buffering the upload in JS.
      const key = pendingKey(id);
      const saved = await bucket.put(key, stream, { onlyIf: { etagDoesNotMatch: '*' } });
      const object = saved ?? await bucket.head(key);
      if (!object || object.size !== length) throw new HttpError(409, '上传内容不完整');
      // Keep the staged upload if the call outcome is uncertain. Retrying with the same token is safe.
      if (!await jobs.enqueue(id, object.etag, english)) throw new HttpError(503, '发布队列已满，请稍后重试');
    },
    status(id) {
      return jobs.status(id);
    },
  };
}

export function mapInsertStatement(db, item) {
  return db.prepare(SQL.INSERT_MAP).bind(
    item.id, item.title, item.author, item.source_name, item.owner_hash,
    item.listed, item.created_at, item.bytes, item.stats,
  );
}

export class PublicationQueue extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY, etag TEXT NOT NULL, english INTEGER NOT NULL,
      state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      due INTEGER NOT NULL, expires INTEGER NOT NULL DEFAULT 0,
      plan TEXT, failure TEXT
    )`);
    this.sql.exec('CREATE INDEX IF NOT EXISTS jobs_due ON jobs (state, due)');
    this.sql.exec('CREATE INDEX IF NOT EXISTS jobs_expiry ON jobs (expires)');
  }

  async enqueue(id, etag, english) {
    // Arm first in the same durable transaction as the queue insert.
    return this.ctx.storage.transaction(async tx => {
      if (this.sql.exec('SELECT 1 FROM jobs WHERE id=?', id).toArray().length) return true;
      const { n } = this.sql.exec("SELECT count(*) AS n FROM jobs WHERE state IN ('queued','running')").one();
      if (n >= MAX_QUEUED) return false;
      const now = Date.now();
      const alarm = await tx.getAlarm();
      if (alarm === null || alarm > now + 100) await tx.setAlarm(now + 100);
      this.sql.exec("INSERT INTO jobs (id,etag,english,state,due) VALUES (?,?,?,'queued',?)", id, etag, Number(english), now);
      return true;
    });
  }

  async wake() {
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null && this.sql.exec("SELECT 1 FROM jobs WHERE state IN ('queued','running') LIMIT 1").toArray().length) {
      await this.ctx.storage.setAlarm(Date.now() + 100);
    }
  }

  async status(id) {
    const row = this.sql.exec('SELECT state, plan, failure, expires FROM jobs WHERE id=?', id).toArray()[0];
    if (!row) return await this.#receipt(id) ? expiredPublication : null;
    if (row.expires && row.expires <= Date.now()) return expiredPublication;
    if (row.state === 'failed') return { state: row.state, ...JSON.parse(row.failure) };
    if (row.state === 'published') {
      const { item, token } = JSON.parse(row.plan);
      return { state: row.state, map: { ...publicMap(item, 0), ownerToken: token, url: '/m/' + item.id } };
    }
    return { state: row.state };
  }

  async alarm() {
    const now = Date.now();
    this.sql.exec('DELETE FROM jobs WHERE expires > 0 AND expires <= ?', now);
    const row = this.sql.exec(`SELECT * FROM jobs WHERE state IN ('queued','running') AND due<=?
      ORDER BY due, id LIMIT 1`, now).toArray()[0];
    if (row) await this.#process(row);
    // Reread after processing, so jobs submitted while awaiting R2/D1 are scheduled too.
    await this.ctx.storage.transaction(async tx => {
      const due = this.sql.exec(`SELECT due FROM jobs WHERE state IN ('queued','running')
        ORDER BY due LIMIT 1`).toArray()[0]?.due;
      const expiry = this.sql.exec('SELECT expires FROM jobs WHERE expires > 0 ORDER BY expires LIMIT 1').toArray()[0]?.expires;
      const next = Math.min(due ?? Infinity, expiry ?? Infinity);
      if (Number.isFinite(next)) await tx.setAlarm(Math.max(Date.now() + 100, next));
      else await tx.deleteAlarm();
    });
  }

  async #process(row) {
    const { id } = row;
    const attempts = row.attempts + 1;
    this.sql.exec("UPDATE jobs SET state='running', attempts=? WHERE id=?", attempts, id);
    let plan = row.plan && JSON.parse(row.plan);
    try {
      if (await this.#recoverReceipt(id, plan)) return;
      if (attempts > MAX_ATTEMPTS) throw new HttpError(503, '请重试发布地图');
      const object = await this.env.MAPS.get(pendingKey(id), { onlyIf: { etagMatches: row.etag } });
      if (!object?.body) throw new HttpError(400, '上传内容不完整');
      // The cap applies in the Alarm runtime, independently of the legacy synchronous path.
      const configuredLimit = Number(this.env.MAX_ASYNC_INFLATED_MB);
      const limit = (Number.isSafeInteger(configuredLimit) && configuredLimit > 0
        ? Math.min(configuredLimit, DEFAULT_INFLATED_MIB) : DEFAULT_INFLATED_MIB) * MIB;
      const { payloadOffset, payloadLength, thumb, thumbType, stats, publishMeta } =
        await validatePublicationStream(object.body, object.size, limit);
      if (!plan) {
        const db = this.env.DB;
        let mapId;
        for (let attempt = 0; attempt < 8; attempt++) {
          const candidate = randomMapId();
          if (!await db.prepare(SQL.MAP_EXISTS).bind(candidate).first()) {
            mapId = candidate;
            break;
          }
        }
        if (!mapId) throw new Error('Could not reserve a map ID');
        const token = randomBytes(24).toString('base64url');
        const item = publicationRecord(publishMeta, stats, payloadLength, mapId, token, Date.now(), !!row.english);
        plan = { item, token };
        this.sql.exec('UPDATE jobs SET plan=? WHERE id=?', JSON.stringify(plan), id);
      }
      const [mapKey, thumbKey] = keysFor(plan.item.id);
      // Read exactly the compressed payload again, from the validated object
      // revision. Its known-length R2 body can be written without buffering.
      const payload = await this.env.MAPS.get(pendingKey(id), {
        onlyIf: { etagMatches: row.etag },
        range: { offset: payloadOffset, length: payloadLength },
      });
      if (!payload?.body) throw new HttpError(400, '上传内容不完整');
      try {
        await this.#putOnce(id, mapKey, payload.body, 'application/octet-stream');
      } finally {
        // A conditional put can leave the read body unconsumed on retries.
        try { await payload.body.cancel(); } catch {}
      }
      if (thumbType) await this.#putOnce(id, thumbKey, thumb, thumbType);
      await this.env.DB.batch([
        mapInsertStatement(this.env.DB, plan.item),
        this.env.DB.prepare('INSERT INTO publish_receipts (job_id, created_at, map_id) VALUES (?, ?, ?)').bind(id, Date.now(), plan.item.id),
      ]);
      await this.#finish(id, 'published');
    } catch (error) {
      // D1 may have committed even if the acknowledgment or a later operation failed.
      if (plan && await this.#recoverReceipt(id, plan)) return;
      if (!(error instanceof HttpError) && attempts < MAX_ATTEMPTS) {
        this.sql.exec("UPDATE jobs SET state='queued', due=? WHERE id=?", Date.now() + 1000 * 2 ** attempts, id);
        console.error('Map publish will retry', error);
        return;
      }
      await this.#discardPlan(id, plan);
      const failure = error instanceof HttpError ? { status: error.status, error: error.message }
        : { status: 503, error: '请重试发布地图' };
      await this.#finish(id, 'failed', failure);
    }
  }

  #receipt(id) {
    return this.env.DB.prepare('SELECT map_id FROM publish_receipts WHERE job_id=?').bind(id).first();
  }

  async #recoverReceipt(id, plan) {
    const receipt = await this.#receipt(id);
    if (!receipt) return false;
    let matches = plan && receipt.map_id === plan.item.id;
    if (plan && receipt.map_id === null) {
      // Older commits wrote only the job digest. A saved plan can recover that
      // commit while its map row still proves the ID and owner belong together.
      const committed = await this.#mapById(plan.item.id);
      matches = committed?.owner_hash === plan.item.owner_hash;
      if (matches) {
        await this.env.DB.prepare('UPDATE publish_receipts SET map_id=? WHERE job_id=? AND map_id IS NULL')
          .bind(plan.item.id, id).run();
      }
    }
    if (matches) {
      await this.#finish(id, 'published');
    } else {
      await this.#discardPlan(id, plan);
      const { status, error } = expiredPublication;
      await this.#finish(id, 'failed', { status, error });
    }
    return true;
  }

  #mapById(id) {
    return this.env.DB.prepare('SELECT owner_hash FROM maps WHERE id=?').bind(id).first();
  }

  async #discardPlan(id, plan) {
    if (!plan || await this.#mapById(plan.item.id)) return;
    for (const key of keysFor(plan.item.id)) {
      const object = await this.env.MAPS.head(key);
      if (object?.customMetadata?.publication === id) await this.env.MAPS.delete(key);
    }
  }

  async #putOnce(id, key, content, contentType) {
    const bucket = this.env.MAPS;
    const object = await bucket.put(key, content, {
      onlyIf: { etagDoesNotMatch: '*' },
      httpMetadata: { contentType },
      customMetadata: { publication: id },
    });
    if (!object && (await bucket.head(key))?.customMetadata?.publication !== id) {
      throw new HttpError(503, '请重试发布地图');
    }
  }

  async #finish(id, state, failure = null) {
    this.sql.exec('UPDATE jobs SET state=?, expires=?, failure=?, plan=CASE WHEN ? THEN NULL ELSE plan END WHERE id=?',
      state, Date.now() + RETENTION, failure && JSON.stringify(failure), Number(!!failure), id);
    try { await this.env.MAPS.delete(pendingKey(id)); }
    catch (error) { console.error('Could not clean up staged map', error); }
  }
}
