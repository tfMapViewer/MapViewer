import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { trafficCounter } from '../server/traffic.js';

test('daily visitors deduplicate per scope and expire at Hong Kong midnight', () => {
  const db = new DatabaseSync(':memory:');
  const count = trafficCounter(db);
  const evening = Date.parse('2026-11-25T15:59:59Z');
  for (const visitor of ['a', 'a', 'b']) count(visitor, [''], evening);
  count('a', ['one'], evening);
  count('a', ['one'], evening);
  count('a', ['two'], evening);
  count('a', [''], evening + 1000);
  assert.deepEqual(db.prepare('SELECT day,map_id,visitors,views FROM traffic_daily ORDER BY day,map_id').all().map(Object.values), [
    ['2026-11-25','',2,3], ['2026-11-25','one',1,2], ['2026-11-25','two',1,1], ['2026-11-26','',1,1],
  ]);
  assert.equal(db.prepare('SELECT count(*) AS n FROM traffic_seen').get().n, 1);
  db.close();
});
