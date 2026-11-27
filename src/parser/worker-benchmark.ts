// Dynamically imported only when a benchmark harness injects window.__tf3SaveBench.
import type { ParsedMap } from '../shared/types.ts';
import type { RawStore } from './raw-store.ts';
import { outputDigest } from './bench-digest.ts';

export function benchmark(request: { experiment?: unknown }) {
  const settings = request.experiment as { store?: string; digest?: boolean; cachePages?: number };
  const allocations: Record<string, number> = {};
  let start = 0;
  return {
    mode: settings.store,
    start() { start = performance.now(); },
    cachePages: Math.max(2, Math.min(settings.cachePages || 16, 16)),
    allocation(label: string, bytes: number) { allocations[label] = Math.max(allocations[label] ?? 0, bytes); },
    async complete(map: ParsedMap, finished: number, store?: RawStore, tempFileBytes?: number, estimate?: number) {
      const parseMs = finished - start;
      const estimateAfterCleanup = store && await navigator.storage.estimate?.().then(e => e.usage).catch(() => undefined);
      const digest = settings.digest ? await outputDigest(map) : undefined;
      postMessage({ bench: { store: store ? 'opfs' : 'memory', allocations, parseMs, rawSize: map.rawSize,
        storeStats: store?.stats(), tempFileBytes, estimate, estimateAfterCleanup, digest } });
    },
    error(err: unknown) { postMessage({ bench: { error: String(err) } }); },
  };
}
