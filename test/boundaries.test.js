import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'vite';
import { chromium } from 'playwright-core';
import { encodeMap } from '../dist/node/shared/mapdata.js';

const execFileAsync = promisify(execFile);
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const CHROMIUM = process.env.CHROMIUM || '/usr/bin/chromium';

function listFiles(dir, extRe = /\.(ts|js)$/) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, extRe));
    else if (extRe.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

function walkAst(node, visit) {
  if (!node || typeof node !== 'object') return;
  visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const item of value) walkAst(item, visit);
    } else if (value && typeof value === 'object' && typeof value.type === 'string') {
      walkAst(value, visit);
    }
  }
}

function isImportMetaUrl(node) {
  return node?.type === 'MemberExpression'
    && !node.computed
    && node.property?.type === 'Identifier'
    && node.property.name === 'url'
    && node.object?.type === 'MetaProperty'
    && node.object.meta?.name === 'import'
    && node.object.property?.name === 'meta';
}

function stringLiteral(node) {
  if (node?.type === 'TemplateLiteral' && !node.expressions.length) return node.quasis[0].value.cooked;
  return node?.type === 'Literal' && typeof node.value === 'string' ? node.value : null;
}

/**
 * Parse a JS/TS module with OXC (via Vite) and classify every dependency:
 * - 'type': erased TypeScript type-only import/export
 * - 'runtime-static': static value import or re-export (including side-effect imports)
 * - 'runtime-dynamic': dynamic import(...)
 * - 'worker': new Worker(...) instantiation (with resolved URL specifier when literal)
 */
function collectDependencies(filePath, source = readFileSync(filePath, 'utf8')) {
  const parsed = parseSync(filePath, source);
  assert.equal(parsed.errors.length, 0, `AST parse errors in ${filePath}: ${parsed.errors.map(e => e.message).join('; ')}`);
  const deps = [];
  const resolveTarget = spec => {
    if (spec.startsWith('/bundle/')) return 'dist/client' + spec;
    if (spec.startsWith('.')) return relative(ROOT, resolve(dirname(filePath), spec)).replaceAll('\\', '/');
    return null;
  };

  for (const stmt of parsed.program.body) {
    if (!stmt.source) continue;
    const spec = stmt.source.value;
    // With verbatimModuleSyntax, import { type T } still evaluates its module.
    const typeOnly = stmt.importKind === 'type' || stmt.exportKind === 'type' ||
      (stmt.type === 'ExportNamedDeclaration' && stmt.specifiers.length > 0 &&
        stmt.specifiers.every(s => s.exportKind === 'type'));
    deps.push({ kind: typeOnly ? 'type' : 'runtime-static', spec, target: resolveTarget(spec) });
  }

  let hasNewWorker = false;
  let hasDomOrWorkerCtor = false;
  walkAst(parsed.program, node => {
    if (node.type === 'ImportExpression') {
      const spec = stringLiteral(node.source);
      deps.push({
        kind: 'runtime-dynamic',
        spec: spec ?? '<dynamic>',
        target: spec ? resolveTarget(spec) : null,
      });
    } else if (node.type === 'NewExpression' && node.callee?.type === 'Identifier') {
      const ctor = node.callee.name;
      if (ctor === 'Worker' || ctor === 'DOMParser' || ctor === 'Path2D') hasDomOrWorkerCtor = true;
      if (ctor === 'Worker') {
        hasNewWorker = true;
        const arg0 = node.arguments?.[0];
        let spec = stringLiteral(arg0);
        if (!spec && arg0?.type === 'NewExpression' && arg0.callee?.type === 'Identifier' && arg0.callee.name === 'URL') {
          const base = arg0.arguments?.[1];
          if (isImportMetaUrl(base) || (base?.operator === '+' && isImportMetaUrl(base.right))) spec = stringLiteral(arg0.arguments?.[0]);
        }
        deps.push({
          kind: 'worker',
          spec: spec ?? '<worker>',
          target: spec ? resolveTarget(spec) : null,
        });
      }
    }
  });

  return { deps, hasNewWorker, hasDomOrWorkerCtor };
}

function minimalSaveBuffer() {
  const list = 256;
  const q = list + 32 + 2 * 12;
  const buf = Buffer.alloc(q + 2 * 8454);
  buf.writeUInt32LE(0x2a2a6674, 0);
  buf.writeUInt32LE(604, 4);
  for (const at of [list - 8, list - 4, q - 28, q - 4]) buf.writeUInt32LE(2, at);
  buf.writeUInt32LE(1, list + 12);
  for (const at of [q, q + 8454]) buf.writeUInt32LE(4225, at);
  return buf;
}

test('AST dependency extractor detects side-effect imports between exports and later imports, and separates type vs runtime', () => {
  const samplePath = join(ROOT, 'src/viewer/synthetic-check.ts');
  const sample = [
    'export const x = 1;',
    "import '../parser/parse.ts';",
    "import type { SaveLoadTask } from '../client/save-loader.ts';",
    "import { y } from './ok.ts';",
    "import { type T } from './side-effects.ts';",
    "export type { MapData } from '../shared/types.ts';",
    'export const load = () => import("../parser/modhub.ts");',
    'export const make = () => new Worker(new URL("../parser/worker.ts", import.meta.url));',
  ].join('\n');

  const { deps, hasNewWorker } = collectDependencies(samplePath, sample);
  assert.equal(hasNewWorker, true);
  assert.deepEqual(
    deps.map(d => [d.kind, d.target]),
    [
      ['runtime-static', 'src/parser/parse.ts'],
      ['type', 'src/client/save-loader.ts'],
      ['runtime-static', 'src/viewer/ok.ts'],
      ['runtime-static', 'src/viewer/side-effects.ts'],
      ['type', 'src/shared/types.ts'],
      ['runtime-dynamic', 'src/parser/modhub.ts'],
      ['worker', 'src/parser/worker.ts'],
    ],
  );
});

test('module import graph enforces parser / shared contract / viewer / client adapter / server boundaries', () => {
  // 1. src/shared: pure contract + codec + identity tables only (no browser DOM/Worker APIs)
  for (const file of listFiles(join(ROOT, 'src/shared'))) {
    const rel = relative(ROOT, file);
    const { deps, hasDomOrWorkerCtor } = collectDependencies(file);
    assert.equal(hasDomOrWorkerCtor, false, `${rel} must not use browser DOM/Worker constructors`);
    for (const dep of deps) {
      assert.ok(dep.target?.startsWith('src/shared/'), `${rel} must only import from src/shared/, found ${dep.spec} (${dep.kind})`);
    }
  }

  // 2. src/parser: save extraction engine depends only on src/parser, src/shared, and src/vendor
  for (const file of listFiles(join(ROOT, 'src/parser'), /\.(ts|mts|js|mjs)$/)) {
    const rel = relative(ROOT, file);
    const { deps } = collectDependencies(file);
    for (const dep of deps) {
      assert.ok(
        dep.target?.startsWith('src/parser/') || dep.target?.startsWith('src/routing/') || dep.target?.startsWith('src/shared/') || dep.target?.startsWith('src/vendor/'),
        `${rel} must not depend on frontend or server, found ${dep.spec} (${dep.kind})`,
      );
    }
  }

  for (const file of listFiles(join(ROOT, 'src/routing'), /\.(ts|mts|js|mjs)$/)) {
    for (const dep of collectDependencies(file).deps) {
      if (dep.target) assert.ok(dep.target.startsWith('src/routing/') || dep.target.startsWith('src/shared/'),
        `Replay must run without the raw save reader: ${relative(ROOT,file)} imports ${dep.target}`);
    }
  }
  // 3. src/viewer: map display & i18n must never import src/parser or src/vendor or spawn Workers
  for (const file of listFiles(join(ROOT, 'src/viewer'))) {
    const rel = relative(ROOT, file);
    const isPage = rel === 'src/viewer/viewer-page.ts';
    const { deps, hasNewWorker } = collectDependencies(file);
    assert.equal(hasNewWorker, false, `${rel} must delegate save workers through the client adapter`);
    for (const dep of deps) {
      assert.ok(!dep.target?.startsWith('src/parser/'), `${rel} must not import parser module ${dep.spec}`);
      assert.ok(!dep.target?.startsWith('src/vendor/'), `${rel} must not import vendor lib ${dep.spec}`);
      if (!isPage) {
        assert.ok(
          dep.target?.startsWith('src/viewer/') || dep.target?.startsWith('src/shared/'),
          `${rel} must only import from src/viewer/ or src/shared/, found ${dep.spec} (${dep.kind})`,
        );
      } else if (dep.target === 'src/client/save-loader.ts') {
        assert.equal(dep.kind, 'type', 'viewer-page.ts may only import types from save-loader.ts');
      }
    }
  }

  // 4. src/client: entry shell connects viewer and save-loader only lazily; only save-loader spawns the parser worker
  {
    const tempDeps = collectDependencies(join(ROOT, 'src/parser/opfs-temp.ts')).deps.filter(d => d.kind !== 'type');
    assert.deepEqual(tempDeps, [], 'src/parser/opfs-temp.ts must stay dependency-free for main-thread cleanup');
    for (const file of listFiles(join(ROOT, 'src/client'))) {
      for (const dep of collectDependencies(file).deps) {
        if (dep.kind === 'type') continue;
        if (/^src\/(parser|vendor)\//.test(dep.target)) {
          const isWorker = dep.kind === 'worker' && dep.target === 'src/parser/worker.ts';
          const isTempCleanup = dep.kind === 'runtime-static' && dep.target === 'src/parser/opfs-temp.ts';
          assert.ok(relative(ROOT, file) === 'src/client/save-loader.ts' && (isWorker || isTempCleanup),
            `Unexpected engine dependency in ${file}: ${dep.spec}`);
        }
      }
    }
    const appDeps = collectDependencies(join(ROOT, 'src/client/app.ts'));
    assert.equal(appDeps.hasNewWorker, false, 'src/client/app.ts must not spawn Worker directly');
    for (const dep of appDeps.deps) {
      assert.ok(!dep.target?.startsWith('src/parser/'), `src/client/app.ts must not import parser directly: ${dep.spec}`);
      if (dep.target === 'src/viewer/viewer-page.ts' || dep.target === 'src/client/save-loader.ts') {
        assert.ok(dep.kind === 'type' || dep.kind === 'runtime-dynamic', `src/client/app.ts must lazy-load ${dep.target}, got ${dep.kind}`);
      }
    }
    const loaderDeps = collectDependencies(join(ROOT, 'src/client/save-loader.ts'));
    assert.equal(loaderDeps.hasNewWorker, true, 'src/client/save-loader.ts must own the parser Worker');
    assert.deepEqual(
      loaderDeps.deps.filter(d => d.kind === 'worker').map(d => d.target),
      ['src/parser/worker.ts'],
    );
  }

  // 5. server: must never import parser, viewer, or vendor modules; shared core must stay platform-agnostic
  const sharedServerFiles = new Set(['server/app.js', 'server/sql.js', 'server/discovery.js', 'server/messages.js']);
  const serverI18nModules = new Set([
    'dist/node/i18n/kofi-shell.js',
    'dist/node/i18n/payload.js',
    'dist/node/i18n/request-language.js',
    'dist/node/i18n/site-contact.js',
  ]);
  const nodeOnlyBuiltins = new Set(['node:http', 'node:https', 'node:fs', 'node:fs/promises', 'node:path', 'node:sqlite', 'node:stream', 'node:stream/promises', 'node:url']);
  for (const file of listFiles(join(ROOT, 'server'))) {
    const rel = relative(ROOT, file).replaceAll('\\', '/');
    const { deps } = collectDependencies(file);
    for (const dep of deps) {
      if (!dep.target) {
        if (sharedServerFiles.has(rel)) {
          assert.ok(!nodeOnlyBuiltins.has(dep.spec), `${rel} must stay Worker-compatible and not import ${dep.spec}`);
        }
        continue; // node:* built-ins
      }
      assert.ok(
        dep.target.startsWith('server/') || dep.target.startsWith('dist/node/shared/') || serverI18nModules.has(dep.target),
        `${rel} must only import server modules, shared data modules or approved i18n modules, found ${dep.spec} (${dep.kind})`,
      );
      if (sharedServerFiles.has(rel)) {
        assert.ok(dep.target !== 'server/node-adapter.js' && dep.target !== 'server/server.js',
          `${rel} must not depend on Node adapter ${dep.target}`);
      }
    }
  }

  // 5b. Cloudflare runtime can use its own adapter modules and the shared server.
  const cloudflareAdapters = new Set(['deploy/cloudflare/worker.js', 'deploy/cloudflare/publication.js']);
  for (const rel of cloudflareAdapters) {
    for (const dep of collectDependencies(join(ROOT, rel)).deps) {
      if (!dep.target) {
        assert.ok(!nodeOnlyBuiltins.has(dep.spec), `${rel} must not import Node-only builtin ${dep.spec}`);
        continue;
      }
      assert.ok(
        cloudflareAdapters.has(dep.target) || sharedServerFiles.has(dep.target),
        `${rel} must only import Cloudflare adapter or shared server modules, found ${dep.spec}`,
      );
    }
  }

  // 6. CLI save extractor must not depend on viewer or client modules
  for (const dep of collectDependencies(join(ROOT, 'tools/parse-save.js')).deps) {
    if (!dep.target) continue;
    assert.ok(
      dep.target.startsWith('dist/node/parser/') || dep.target.startsWith('dist/node/shared/'),
      `tools/parse-save.js must not depend on viewer/client, found ${dep.spec} (${dep.kind})`,
    );
  }
});

test('CLI parse-save runs standalone without viewer, client, or server files', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'tf3-cli-standalone-'));
  try {
    await writeFile(join(scratch, 'package.json'), JSON.stringify({ type: 'module' }));
    await mkdir(join(scratch, 'dist/node'), { recursive: true });
    await mkdir(join(scratch, 'tools'), { recursive: true });
    await cp(join(ROOT, 'dist/node/routing'), join(scratch, 'dist/node/routing'), { recursive:true });
    await cp(join(ROOT, 'dist/node/parser'), join(scratch, 'dist/node/parser'), { recursive: true });
    await cp(join(ROOT, 'dist/node/shared'), join(scratch, 'dist/node/shared'), { recursive: true });
    await cp(join(ROOT, 'dist/node/vendor'), join(scratch, 'dist/node/vendor'), { recursive: true });
    await cp(join(ROOT, 'tools/parse-save.js'), join(scratch, 'tools/parse-save.js'));

    const savePath = join(scratch, 'minimal.sav');
    const outPath = join(scratch, 'minimal.tf3map');
    await writeFile(savePath, minimalSaveBuffer());

    const { stdout } = await execFileAsync(process.execPath, [join(scratch, 'tools/parse-save.js'), savePath, outPath], {
      cwd: scratch,
    });
    assert.match(stdout, /"game":\s*604/);
    assert.match(stdout, /payload bytes \d+/);
    assert.ok(existsSync(outPath));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test('Docker runtime stage COPY layout boots and serves healthz and bilingual shells', async () => {
  const dockerfile = readFileSync(join(ROOT, 'Dockerfile'), 'utf8');
  const runtimeStage = dockerfile.split(/^FROM\s+/m).at(-1) ?? '';
  const copyLines = runtimeStage
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => /^COPY\s+/.test(line));
  assert.ok(copyLines.length > 0, 'Dockerfile runtime stage must contain COPY directives');

  const scratch = await mkdtemp(join(tmpdir(), 'tf3-docker-runtime-'));
  let child;
  try {
    for (const line of copyLines) {
      const tokens = line.replace(/^COPY\s+/, '').split(/\s+/).filter(t => !t.startsWith('--'));
      const destRaw = tokens.pop();
      assert.ok(destRaw && tokens.length > 0, `unexpected COPY syntax: ${line}`);
      for (const srcRaw of tokens) {
        const relSrc = srcRaw.replace(/^\/app\//, '').replace(/^\.\//, '');
        const absSrc = join(ROOT, relSrc);
        const destBase = destRaw.replace(/^\.\//, '');
        const absDest = destRaw.endsWith('/') || destRaw === '.'
          ? join(scratch, destBase, basename(relSrc))
          : join(scratch, destBase);
        await mkdir(dirname(absDest), { recursive: true });
        await cp(absSrc, absDest, { recursive: statSync(absSrc).isDirectory() });
      }
    }

    const dataDir = join(scratch, 'data');
    await mkdir(dataDir, { recursive: true });
    const port = await new Promise((resolvePort, rejectPort) => {
      const probe = createNetServer();
      probe.once('error', rejectPort);
      probe.listen(0, '127.0.0.1', () => {
        const addr = probe.address();
        probe.close(err => (err ? rejectPort(err) : resolvePort(addr.port)));
      });
    });

    child = spawn(process.execPath, [join(scratch, 'server/server.js')], {
      cwd: scratch,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        HOST: '127.0.0.1',
        PORT: String(port),
        DATA_DIR: dataDir,
        ENGLISH_HOSTS: 'localhost',
        NODE_NO_WARNINGS: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr += chunk; });

    await new Promise((ready, fail) => {
      let stdout = '';
      const timer = setTimeout(() => fail(new Error(`server startup timeout\n${stdout}\n${stderr}`)), 10000);
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        stdout += chunk;
        if (stdout.includes('listening on')) {
          clearTimeout(timer);
          ready();
        }
      });
      child.once('exit', code => {
        clearTimeout(timer);
        fail(new Error(`server exited early with code ${code}\n${stderr}`));
      });
    });

    const health = await fetch(`http://127.0.0.1:${port}/healthz`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });

    const zhRes = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(zhRes.status, 200);
    assert.match(await zhRes.text(), /<html[^>]+lang="zh-CN"/);

    const enRes = await fetch(`http://localhost:${port}/`);
    assert.equal(enRes.status, 200);
    assert.match(await enRes.text(), /<html[^>]+lang="en"/);

    const enMissing = await fetch(`http://localhost:${port}/api/maps/0000000000`);
    assert.equal(enMissing.status, 404);
    assert.equal((await enMissing.json()).error, 'Map not found. The author may have deleted it.');
  } finally {
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise(ok => child.once('exit', ok));
    }
    await rm(scratch, { recursive: true, force: true });
  }
});

function builtClientGraph() {
  const clientDir = join(ROOT, 'dist/client');
  const html = readFileSync(join(clientDir, 'index.html'), 'utf8');
  const entryMatch = html.match(/<script\s+type="module"[^>]*\bsrc="([^"]+)"/);
  assert.ok(entryMatch, 'dist/client/index.html must include module entry script');
  const entryRel = join('dist/client', entryMatch[1].replace(/^\/+/, ''));
  assert.ok(existsSync(join(ROOT, entryRel)), `built entry chunk missing: ${entryRel}`);

  // Build AST graph for every chunk under dist/client/bundle/
  const bundleFiles = listFiles(join(clientDir, 'bundle'), /\.js$/).map(f => relative(ROOT, f).replaceAll('\\', '/'));
  const graph = new Map(bundleFiles.map(rel => [rel, collectDependencies(join(ROOT, rel))]));

  const workerSpawners = bundleFiles.filter(rel => graph.get(rel).deps.some(d => d.kind === 'worker' && graph.has(d.target)));
  assert.equal(workerSpawners.length, 1, `expected exactly one chunk spawning Worker, found: ${workerSpawners.join(', ')}`);
  const saveLoaderChunk = workerSpawners[0];
  const workerChunk = graph.get(saveLoaderChunk).deps.find(d => d.kind === 'worker')?.target;
  assert.ok(workerChunk && graph.has(workerChunk), `expected resolved worker chunk from ${saveLoaderChunk}`);

  const reachable = (start, kinds) => {
    const seen = new Set();
    const stack = [start];
    while (stack.length) {
      const cur = stack.pop();
      if (!cur || seen.has(cur) || !graph.has(cur)) continue;
      seen.add(cur);
      for (const dep of graph.get(cur).deps) {
        if (dep.target && kinds.includes(dep.kind)) stack.push(dep.target);
      }
    }
    return seen;
  };

  return { graph, entryRel, reachable, saveLoaderChunk, workerChunk };
}

test('browser build keeps benchmark diagnostics lazy and free of localStorage switches', () => {
  const { graph, entryRel, reachable, saveLoaderChunk, workerChunk } = builtClientGraph();
  const staticFromApp = new Set([
    ...reachable(entryRel, ['runtime-static']),
    ...reachable(saveLoaderChunk, ['runtime-static']),
    ...reachable(workerChunk, ['runtime-static']),
  ]);
  for (const file of listFiles(join(ROOT, 'dist/client/bundle'), /\.js$/)) {
    const code = readFileSync(file, 'utf8');
    assert.doesNotMatch(code, /tf3\.experiment/, `${file} must not expose localStorage experiment switches`);
    if (staticFromApp.has(relative(ROOT, file).replaceAll('\\', '/'))) {
      assert.doesNotMatch(code, /fieldDigests|bench\.sav/, `${file} must keep benchmark digest code in its lazy chunk`);
    }
  }
});

test('built client bundle static/dynamic dependency graph isolates viewer from save engine', () => {
  const { graph, entryRel, reachable, saveLoaderChunk, workerChunk } = builtClientGraph();
  // 1. Entry chunk must NOT statically import viewer-page, save-loader, or worker
  const entryStatic = reachable(entryRel, ['runtime-static']);
  assert.ok(!entryStatic.has(saveLoaderChunk), 'entry chunk must not statically import save-loader');
  assert.ok(!entryStatic.has(workerChunk), 'entry chunk must not statically import worker');

  // 2. Entry chunk dynamically imports both viewer-page and save-loader
  const entryDynamicTargets = graph.get(entryRel).deps.filter(d => d.kind === 'runtime-dynamic').map(d => d.target);
  assert.ok(entryDynamicTargets.includes(saveLoaderChunk), 'entry chunk must dynamically import save-loader');
  const viewerChunk = entryDynamicTargets.find(t => t && t !== saveLoaderChunk);
  assert.ok(viewerChunk && !entryStatic.has(viewerChunk), 'entry chunk must dynamically (not statically) import viewer chunk');

  // A shared page loads the viewer's static dependencies, including shared entry helpers.
  const viewerAll = reachable(viewerChunk, ['runtime-static']);
  assert.ok(!viewerAll.has(saveLoaderChunk), 'viewer bundle graph must not reach save-loader');
  assert.ok(!viewerAll.has(workerChunk), 'viewer bundle graph must not reach parser worker');
  for (const chunk of viewerAll) {
    assert.equal(graph.get(chunk).hasNewWorker, false, `viewer-reachable chunk ${chunk} must not spawn Worker`);
  }
});

test(
  'shared map route renders in Chromium without requesting save engine chunks',
  { skip: !existsSync(CHROMIUM) ? 'chromium missing' : false },
  async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'tf3-shared-isolation-'));
    process.env.DATA_DIR = dataDir;
    const { server } = await import('../server/server.js');
    await new Promise(ok => server.listen(0, '127.0.0.1', ok));
    const base = 'http://127.0.0.1:' + server.address().port;
    let browser;
    try {
      const payload = await encodeMap({
        version: 605,
        date: '1938-10-03',
        sourceSha256: '1'.repeat(64),
        terrain: { w: 16, h: 16, left: 0, top: 128, pixels: new Uint8Array(256).fill(20) },
        edges: [],
        cities: [{ name: '测试城', x: 64, y: 64, buildings: 12 }],
        fac: [],
      }, { sourceName: 'shared-isolation.sav' });
      const meta = Buffer.from(JSON.stringify({ title: '边界测试地图', author: 'test', listed: true, sourceName: 'shared-isolation.sav' }));
      const thumb = Buffer.from('RIFF\x18\x00\x00\x00WEBPVP8 \x0c\x00\x00\x000\x01\x00\x9d\x01*\x01\x00\x01\x00\x00\x00', 'binary');
      const head = Buffer.alloc(4);
      head.writeUInt32LE(meta.length, 0);
      const tHead = Buffer.alloc(4);
      tHead.writeUInt32LE(thumb.length, 0);
      const pub = await fetch(base + '/api/maps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: Buffer.concat([head, meta, tHead, thumb, Buffer.from(payload)]),
      });
      assert.equal(pub.status, 201);
      const { id } = await pub.json();

      // Determine engine chunk paths from the built AST graph rather than name heuristics.
      const { saveLoaderChunk, workerChunk, reachable } = builtClientGraph();
      const engineSet = reachable(workerChunk, ['runtime-static', 'runtime-dynamic', 'worker']);
      engineSet.add(saveLoaderChunk);

      browser = await chromium.launch({ executablePath: CHROMIUM, args: ['--no-sandbox'] });
      const page = await browser.newPage();
      const loadedUrls = [];
      page.on('request', req => loadedUrls.push(new URL(req.url()).pathname));
      await page.goto(`${base}/m/${id}`);
      await page.waitForSelector('#overlay', { state: 'hidden' });
      await page.waitForFunction(() => document.querySelector('#v-title')?.textContent === '边界测试地图');

      const engineHits = loadedUrls.filter(u => engineSet.has('dist/client' + u));
      assert.deepEqual(engineHits, [], `shared page loaded save-engine chunks: ${engineHits.join(', ')}`);
    } finally {
      if (browser) await browser.close();
      server.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  },
);
