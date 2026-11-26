import type { MapData, MapSnapshot, WorkerToMainMessage } from '../shared/types.ts';

export type SaveInput = File | { modhubUrl?: string };

export interface SaveLoadCallbacks {
  onSourceName(name: string): void;
  onChoices(names: string[]): void;
  onProgress(message: string, fraction: number | null): void;
  onError(message: string): void;
  onResult(map: MapData, snapshot?: MapSnapshot): void;
}

export interface SaveLoadTask {
  choose(index: number): void;
  cancel(): void;
}

const WORKER_START_ERROR = '无法打开存档，请刷新页面重试，或使用最新版浏览器。';

export function startSaveWorker(input: SaveInput, callbacks: SaveLoadCallbacks): SaveLoadTask {
  let active = true;
  let worker: Worker | null = null;
  const stop = (): void => {
    if (!active) return;
    active = false;
    worker?.terminate();
    worker = null;
  };
  // Return the task before reporting startup errors so callers can track or cancel it.
  const fail = (): void => {
    if (!active) return;
    stop();
    callbacks.onError(WORKER_START_ERROR);
  };

  try {
    worker = new Worker(new URL('../parser/worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<WorkerToMainMessage>) => {
      if (!active) return;
      if ('sourceName' in data) {
        callbacks.onSourceName(data.sourceName);
        return;
      }
      if ('choices' in data) {
        callbacks.onChoices(data.choices);
        return;
      }
      if ('progress' in data) {
        callbacks.onProgress(data.progress, data.fraction ?? null);
        return;
      }
      stop();
      if ('error' in data) {
        callbacks.onError(data.error);
        return;
      }
      callbacks.onResult(data.result, data.snapshot);
    };
    worker.onerror = fail;
    worker.postMessage(input);
  } catch {
    queueMicrotask(fail);
  }

  return {
    choose(index: number): void {
      if (!active || !worker) return;
      try {
        worker.postMessage({ index });
      } catch {
        queueMicrotask(fail);
      }
    },
    cancel: stop,
  };
}
