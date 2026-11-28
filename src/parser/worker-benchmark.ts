// Dynamically imported only when a benchmark harness injects window.__tf3SaveBench.
import type { ParsedMap } from '../shared/types.ts';
import type { RawStore, RawStoreStats } from './raw-store.ts';
import { outputDigest } from './bench-digest.ts';

export function benchmark(request: { experiment?: unknown }) {
  const settings = request.experiment as { store?: string; digest?: boolean; cachePages?: number };
  const allocations: Record<string, number> = {};
  const stages: {name: string; ms: number; readBytes: number}[] = [];
  let start = 0;
  return {
    mode: settings.store,
    start() { start = performance.now(); },
    cachePages: Math.max(2, Math.min(settings.cachePages || 16, 16)),
    stage(name: string, store?: RawStore) {
      stages.push({name, ms: performance.now() - start, readBytes: store?.stats().readBytes ?? stages.at(-1)?.readBytes ?? 0});
    },
    allocation(label: string, bytes: number) { allocations[label] = Math.max(allocations[label] ?? 0, bytes); },
    async complete(map: ParsedMap, finished: number, stats?: RawStoreStats, tempFileBytes?: number, estimate?: number) {
      const parseMs = finished - start;
      const estimateAfterCleanup = stats && await navigator.storage.estimate?.().then(e => e.usage).catch(() => undefined);
      const digest = settings.digest ? await outputDigest(map) : undefined;
      const wasm = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
        .filter(entry => new URL(entry.name).pathname.endsWith('.wasm'));
      postMessage({ bench: { routingWasmRequests: wasm.length,
        routingWasmBytes: wasm.reduce((sum, entry) => sum + entry.encodedBodySize, 0),
        workerTimeOriginMs: performance.timeOrigin, workerStartMs:start,
        store: stats ? 'opfs' : 'memory', allocations, parseMs, rawSize: map.rawSize,
        stages, storeStats: stats, tempFileBytes, estimate, estimateAfterCleanup, digest } });
    },
    error(err: unknown) { postMessage({ bench: { error: String(err) } }); },
  };
}
