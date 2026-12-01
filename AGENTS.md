# TF3 map share

Players open a Transport Fever 3 `.sav` in the browser, preview the map, publish it, and share a link. Published maps can be listed on a community leaderboard with up/down votes (no comments in v1).

## Layout
- `src/shared/`: pure map data contract, codec, and resource identity layer shared by the save engine, viewer, CLI, and server — no CSS colors, SVG/icon paths, translations, rendering transforms, or binary save decompression.
  - `types.ts`: shared TypeScript types for parsed saves, published map payloads, local preview snapshots, and API/worker messages.
  - `formats.ts`: `SUPPORTED_VERSIONS` save format list (shared by parser and server without pulling the parser into the server).
  - `mapdata.ts` + `map-compression.ts`: publish payload codec (v4 lossless raster prediction and shoreline field grouping followed by gzip; JSON meta + int32 edges + terrain bytes, plus coastal tiles since v2 and sampled water depths since v3) and `summarize()`.
  - `local-preview.ts`, `shore4.ts`, `plot-surfaces.ts`, `resource-id.ts`, `resource-keys.ts` (`tables/{resources,missions}.ts`), `industry.ts` (`industry-ids.ts`), `landmarks.ts` (`landmark-ids.ts`): contract facts and resource identity tables only.
- `src/parser/`: independent save extraction engine (zstd + formats 568, 585, 596, 598, 599, 601, 602, 603, 604 and 605). Recovers facts from raw `.sav`/`.zip` files without depending on `src/viewer/` or `src/client/`.
  - `parse.ts` + `site-ground.ts`: core `parseSave()` reader and ground mesh/material classification. Runs unchanged in the browser worker (`worker.ts`) and in Node (`dist/node/parser/parse.js`).
  - `modhub.ts` + `worker.ts`: ZIP member selection and browser Worker entry point.
- `src/viewer/`: independent map renderer, localization, asset selection, and viewer UI. Reads from the `src/shared/` map data contract and never imports `src/parser/` or `src/vendor/`.
  - `map-view.ts`, `terrain.ts`, `topography.ts`, `town-areas.ts`, `road-junctions.ts`, `infrastructure.ts`, `assets.ts`, `map-cover.ts`: canvas renderer, ported from `tf3-experiments/industry4-analysis/save-map.html`. Default to north up. Middle-button horizontal dragging rotates the camera continuously around the viewport centre. The rotation button advances it by 90 degrees. Keep labels upright and preserve world coordinates in map data. The temperate palette uses sage-green land. Water uses measured depths when available and enabled, otherwise a uniform climate colour. The overview and thumbnails use the 8 m raster. Close views use 4 m waterline crossings from the original save when available. Maps published in v1 retain their 8 m shoreline. With a verified water level the parser samples water depths on the same 8 m grid. Payload v3 stores them in decimetres, in raster order for water cells only.
  - `climates.ts`, `plot-surfaces.ts`, `icons.ts`, `industries.ts` (`industry-definitions.ts`), `landmarks.ts` (`landmark-definitions.ts`), `resource-names.ts` (`locales/*.ts`), `types.ts`: viewer palettes, surface colors, icons, industry/landmark plans, and per-language localization dictionaries.
  - `viewer-page.ts`: viewer controller connected to local save extraction only through the `ViewerHost.openSave` adapter injected by `src/client/`.
- `src/client/`: SPA shell and browser integration layer (`app.ts`, `api.ts`, `traffic.ts`, `app.css`) plus `save-loader.ts` (lazy-loaded Worker adapter bridging browser file selection, ZIP choice, progress, and cancellation between `src/parser/worker.ts` and `src/viewer/viewer-page.ts`). Shared map pages (`/m/:id`) never load `save-loader` or the save engine.
- `public/assets/` contains the runtime artwork and catalogue. It includes building top views (SVG parsed into Path2D), icons, footprint boxes for models without a plan, and road/track cross-sections from the route plans.
- Buildings: the parser reads the save's model table (`str namespace, str path, u32 index`) and every instance record (`u32 index, float[16] world matrix`). The matrix already composes construction, slot and in-module transforms, and only the variant the game picked is instanced. The renderer draws each SVG with `transform(matrix)` then `scale(1,-1)`, because SVG y = -model y. Models without a plan but with a manifest bounding box are drawn as simplified footprints. The old grid-based station drawing is used only where neither covers, e.g. maps published before instances existed.
- `index.html` + `src/client/app.ts` + `src/viewer/viewer-page.ts`: SPA with routes `/`, `/community`, `/mine`, `/local`, `/m/:id`. Owner tokens live only in `localStorage`. The viewer chunk and map localization dictionary are dynamically imported only when opening `/local`, `/m/:id`, or a local save.
- `dist/` (build output, ignored by Git): `npm run build` compiles shared Node ESM modules to `dist/node/` (`tsconfig.node.json`) and bundles the browser app with Vite into `dist/client/` (`index.html` + content-hashed `/bundle/*`). Static runtime assets stay in `public/`.
- `server/`: shared Fetch (`Request` -> `Response`) backend core (`app.js`, `sql.js`, `discovery.js`, `traffic.js`, `messages.js`) plus the Node platform adapter (`node-adapter.js`, `server.js`) and CLI traffic report (`traffic-report.js`). Zero-dependency Node (>= 22.13) server using `node:http` and `node:sqlite`. Imports the compiled shared contract and i18n helpers in `dist/node/`. Serves `dist/client/` (immutable cache on `/bundle/*`) and static assets from `public/`. Payloads are stored in `DATA_DIR/maps/<id>.tf3map` plus a `.webp` thumbnail. Metadata and votes are in `DATA_DIR/app.db`. The server re-decodes each upload to validate it and compute its stats.
- `deploy/cloudflare/`: thin Cloudflare Worker adapter (`worker.js`, `schema.sql`, `package.js`) reusing the shared `server/` core with D1, R2 (`MAPS`), Static Assets (`ASSETS`), and `scheduled()` R2 cleanup. Built from the same commit via `npm run build && npm run build:cloudflare` into `dist/cloudflare/` (`worker.mjs` + `assets/`).
- Local design studies (`hero-option-*.html`, `preview-immersive.html`) and format research (`tf3-experiments/`) are ignored.

## Map rendering layers

Classify each new map drawing before choosing how it scales. A feature can have both a physical footprint and a label.

1. **Terrain** uses world metres. Land, water, elevation colours and shoreline follow the camera. Switching raster resolution preserves their position and extent.
2. **Map entities** use the saved position, axes and dimensions. Draw these in `renderWorld`. At overview scale, towns can use a built-up area, industries a footprint, and road and rail lines a minimum readable width. Keep known plots at every zoom, including when all icons have faded. Keep the simpler geometry visible while detailed art loads.
3. **Viewer annotations** use CSS pixels anchored to a map position. Draw names, badges and locator rings in the screen-space pass. Apply label fading, collision handling and marker hit targets here.

Check new entities at close range and below the icon cutoff, with their layer enabled and disabled. Full-map raster exports use the same world drawing. Thumbnail label choices only affect annotations.

Keep the namespace in construction and model IDs when reading modded saves. Use the local resource path to classify stations, depots and warehouses. Match SVGs and bounds by the full ID. A placed transport facility can use its saved ground polygon when its model art is missing. A site with only a known location can still have a marker.

## Commands
- 生产环境只能上线已经提交到 `main` 分支的代码。
- Typecheck & production build: `npm run typecheck`, `npm run build` (`build:node` + `build:client`), `npm run build:cloudflare` (`dist/cloudflare/worker.mjs` + `dist/cloudflare/assets/`).
- Local dev with Vite HMR + API proxy: `DATA_DIR=/tmp/tf3data npm run dev` (Vite on `http://127.0.0.1:5173`, API on `127.0.0.1:8091`; override with `VITE_HOST`/`VITE_PORT`/`API_PORT`).
- Built server (all interfaces for Tailscale access): `npm run build && HOST=0.0.0.0 DATA_DIR=/tmp/tf3data PORT=8091 npm start`
- Tests: `npm test` (runs `build`, `build:cloudflare`, then `node --test test/*.test.js`), or `npm run test:backend` for the dual-runtime Node + `workerd` HTTP contract suite (`miniflare` is locked in `devDependencies`, never installed in production). Set TF3_SAMPLE_NEW and TF3_SAMPLE_OLD for private fixtures and TF3_GAME_DIR for official samples. Missing optional fixtures are skipped.
- Migrate an existing local database offline with `node tools/migrate-map-compression.js DATA_DIR`. This backs up the database and original payloads and verifies byte-for-byte recovery before replacing each file. The viewer reads v1–v4 share files and publishes v4. Local preview snapshots keep parser coordinates and raster arrays separately from the share codec.
- Parse a save from the CLI: `node tools/parse-save.js SAVE.sav [out.tf3map]`. The CLI accepts up to 4 GiB after decompression; browser previews keep a 2 GiB resident-page guard. At 256 MiB of resident output the browser worker tries local OPFS paging. A failed acquisition or prefix copy keeps the 2 GiB guard. The 4 GiB limit applies only after takeover.
- To replace existing artwork, edit its SVG in `public/assets/`. When adding a model, register its resource ID and SVG path in the relevant catalogue or viewer definition. Check the result at overview and close zoom.
- Frame-time benchmark (pans at several zooms): `node tools/bench.js MAP_ID [x,y]` (`DPR=2` for HiDPI). To measure an actual close-up drag through 白山, run `DPR=2 node tools/bench.js MAP_ID -2929.3,12545.3 --drag`. It reports median and p95 canvas frame times in milliseconds.
- Screenshot spots of a published map: `node tools/look.js MAP_ID name=x,y,zoom ...` (writes `/tmp/look-name.png`). The viewer also accepts `/m/ID#@x,y,zoom` with optional clockwise degrees (for example `#@0,0,0.05,90`).
- Local Docker setup: `docker compose up -d --build` (app on 127.0.0.1:8080, data in `./data`), with `deploy/Caddyfile` in front for HTTPS.

## Env vars
`PORT`, `HOST`, `DATA_DIR`, `MAX_UPLOAD_MB` (64), `TRUST_PROXY=1` (behind a reverse proxy), `ADMIN_TOKEN` (a Bearer token that can unlist or delete any map), `PUBLISH_PER_HOUR` (120 site-wide), `VOTES_PER_HOUR` (1800 site-wide).

Set `ENGLISH_HOSTS` on the built server to a comma-separated list of English hostnames without ports. All other hosts default to Simplified Chinese. The header language selector overrides the default for the current host using the tf3_lang cookie. The reverse proxy should preserve the public `Host` header. Both languages use the same build, map IDs and database. Owner tokens stay in the browser storage of the origin used to publish.

For a local check, run `npm run build` and then `ENGLISH_HOSTS=localhost HOST=127.0.0.1 PORT=8091 DATA_DIR=/tmp/tf3-bilingual npm start`. Open `http://localhost:8091` in English and `http://127.0.0.1:8091` in Chinese. The Chromium test in `test/lazy-open.test.js` selects a ZIP member, exports a PNG, publishes a map and opens its link on both hosts.

The first release opens local .sav and .zip files. Mod Hub downloads are disabled, including when a mod.io API key is configured.

## Notes
- Private saves are only for local testing. Never commit `.sav` files or published data.
- The redistribution licence of the game art and model-derived SVGs in `public/assets/` is unverified. Serving them on a public site counts as redistribution, so confirm the licence first. Without `public/assets/`, the viewer falls back to its simplified drawing, but icons are missing too, so regenerate `src/viewer/icons.ts` from your own icons if needed.
- The 朔州 loop and other drawings in `tf3-experiments` are design proposals. Show only what the save contains.

## Game resource names
- Edit map label dictionaries in `src/viewer/locales/` and resource key mappings in `src/shared/tables/`. Redistribution permission for the source translations has not been verified.
- Keep saved names verbatim. Resolve resource types by scoped path, and mission facility names by the enabled mission and verified entity ID. The viewer loads the official resource dictionary for the current site when a map opens.
