// Usage: node tools/replay-map.js MAP.tf3map [query.json]
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { decodeMap } from '../dist/node/shared/mapdata.js';
import { prepareRouting } from '../dist/node/routing/network.mjs';

const [file, queryFile] = process.argv.slice(2);
if (!file) throw Error('Usage: node tools/replay-map.js MAP.tf3map [query.json]');
const bytes = await readFile(file),
  start = performance.now();
const map = await decodeMap(bytes);
const decoded = performance.now();
if (!map.routingFacts) {
  console.log(JSON.stringify({ available: false, cachedLines: map.routes?.lines.length }));
} else {
  const cached = map.routes;
  delete map.routes;
  const session = await prepareRouting(map),
    built = performance.now();
  const document = session.existingLines(),
    solved = performance.now();
  if (cached && map.routeCacheVersion === 1) assert.deepEqual(document, cached);
  const query = queryFile && JSON.parse(await readFile(queryFile, 'utf8'));
  const queryStart = performance.now(),
    result = query && session.query(query);
  console.log(
    JSON.stringify(
      {
        available: true,
        source: map.sourceSha256,
        bytes: bytes.length,
        lines: document.lines.length,
        intervals: document.lines.reduce((n, l) => n + l.legs.length, 0),
        decodeMs: decoded - start,
        buildMs: built - decoded,
        existingRoutesMs: solved - built,
        ...(query && { queryMs: performance.now() - queryStart, result }),
        warnings: session.warnings,
      },
      null,
      2
    )
  );
}
