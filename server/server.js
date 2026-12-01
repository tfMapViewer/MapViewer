// TF3 map share Node server entry. Node >= 22.13, zero runtime dependencies.
// Map payloads live on disk (DATA_DIR/maps), metadata and votes in SQLite (DATA_DIR/app.db).
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNodeServer } from './node-adapter.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const env = process.env;
const PORT = Number(env.PORT || 8080);
const HOST = env.HOST || '0.0.0.0';
const DATA = resolve(env.DATA_DIR || join(ROOT, 'data'));

export { createNodeServer } from './node-adapter.js';

export const server = createNodeServer({
  rootDir: ROOT,
  dataDir: DATA,
  maxUploadBytes: Number(env.MAX_UPLOAD_MB || 64) * 1048576,
  maxInflatedBytes: 256 * 1048576,
  publishPerHour: env.PUBLISH_PER_HOUR ? Number(env.PUBLISH_PER_HOUR) : undefined,
  votesPerHour: env.VOTES_PER_HOUR ? Number(env.VOTES_PER_HOUR) : undefined,
  adminToken: env.ADMIN_TOKEN || '',
  adsenseMode: env.ADSENSE_MODE,
  kofiEnabled: env.KOFI_ENABLED === '1',
  kofiHandle: env.KOFI_HANDLE,
  adsTxtPublisher: env.ADSENSE_PUBLISHER_ID,
  adsTxtHosts: env.ADSENSE_ADS_TXT_HOSTS,
  siteOperator: env.SITE_OPERATOR,
  contactEmail: env.SITE_CONTACT_EMAIL,
  englishHosts: env.ENGLISH_HOSTS || '',
  indexableHosts: env.INDEXABLE_HOSTS || '*',
  trustProxy: env.TRUST_PROXY === '1',
  nodeEnv: env.NODE_ENV || '',
});

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(PORT, HOST, () => console.log(`tf3-map-share listening on http://${HOST}:${PORT} (data: ${DATA})`));
}
