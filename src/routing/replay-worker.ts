// Optional calculation entry. Opening a normal map uses the stored RouteDocument.
import { decodeMap } from '../shared/mapdata.ts';
import { prepareRouting, type RoutingQuery } from './network.mjs';

type Command = { id: number } & (
  | { type: 'open'; bytes: ArrayBuffer }
  | { type: 'routes' }
  | { type: 'query'; query: RoutingQuery }
);
let session: Awaited<ReturnType<typeof prepareRouting>> | undefined;
async function execute(command: Command) {
  if (command.type === 'open') {
    session = undefined;
    const start = performance.now();
    const map = await decodeMap(new Uint8Array(command.bytes), { loadCachedRoutes: false });
    if (!map.routingFacts) return { available: false };
    const decoded = performance.now();
    session = await prepareRouting(map);
    return {
      available: true,
      warnings: session.warnings,
      decodeMs: decoded - start,
      buildMs: performance.now() - decoded,
    };
  }
  if (!session) throw Error('请先打开带路网事实的地图');
  if (command.type === 'routes') return session.existingLines();
  if (command.type === 'query') return session.query(command.query);
  throw Error('未知路网操作');
}
let queue = Promise.resolve();
globalThis.onmessage = ({ data }: MessageEvent<Command>) => {
  queue = queue.then(async () => {
    const start = performance.now();
    try {
      const result = await execute(data);
      globalThis.postMessage({
        id: data.id,
        result,
        workerStartMs: start,
        workerEndMs: performance.now(),
        timeOriginMs: performance.timeOrigin,
      });
    } catch (err) {
      globalThis.postMessage({ id: data.id, error: err instanceof Error ? err.message : String(err) });
    }
  });
};
