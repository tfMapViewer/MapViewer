// Module worker: reads the chosen File locally; the save itself never leaves the browser.
import { parseSave, SaveError } from './parse.ts';
import { snapshotMap } from '../shared/local-preview.ts';
import type { MapSnapshot, WorkerToMainMessage } from '../shared/types.ts';

interface WorkerScope {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(message: WorkerToMainMessage, transfer?: Transferable[]): void;
}

const workerSelf = globalThis as unknown as WorkerScope;

workerSelf.onmessage = async ({ data }: MessageEvent<File>) => {
  try {
    const report = (progress: string, fraction?: number | null) => {
      workerSelf.postMessage({ progress, fraction });
    };
    let file = data;
    if (/\.zip$/i.test(file.name)) {
      const { saveFromArchive } = await import('./modhub.ts');
      file = await saveFromArchive(
        file,
        choices => new Promise<number>(resolve => {
          workerSelf.onmessage = (e: MessageEvent<{ index: number }>) => resolve(e.data.index);
          workerSelf.postMessage({ choices });
        }),
        report,
      );
    }
    workerSelf.postMessage({ sourceName: file.name });
    const map = await parseSave({
      size: file.size,
      read: async (offset, length) => new Uint8Array(await file.slice(offset, offset + length).arrayBuffer()),
    }, report);
    let snapshot: MapSnapshot | undefined;
    try {
      report('正在保存本地预览', .99);
      snapshot = snapshotMap(map);
    } catch {
      // A snapshot size limit must not prevent viewing the parsed map.
    }
    const buffers: ArrayBuffer[] = [map.terrain.pixels.buffer as ArrayBuffer];
    if (map.terrain.depthDm) buffers.push(map.terrain.depthDm.buffer as ArrayBuffer);
    if (map.terrain.shore4) buffers.push(map.terrain.shore4.buffer as ArrayBuffer);
    workerSelf.postMessage({ result: map, snapshot }, buffers);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const oom = err instanceof RangeError || /memory|allocation/i.test(message);
    workerSelf.postMessage({
      error: err instanceof SaveError
        ? err.message
        : oom
          ? '浏览器内存不足，请关闭其他标签页后重试'
          : '无法打开这份存档，请重试。',
    });
  }
};
