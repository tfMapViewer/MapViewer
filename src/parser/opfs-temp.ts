// Private OPFS temporary files for decompressed save bytes (dedicated workers only).
// Each parse gets its own file under one directory. Files are removed after success or failure;
// files left by a terminated worker or a closed tab are removed by the next sweep, unless
// another worker still holds their exclusive sync access handle.
import type { SyncFile } from './raw-store.ts';

export const TEMP_DIR = 'tf3-save-temp';

interface SyncAccessHandle extends SyncFile {
  getSize(): number;
  truncate(size: number): void;
  flush(): void;
  close(): void;
}

interface SyncCapableFileHandle extends FileSystemFileHandle {
  createSyncAccessHandle(): Promise<SyncAccessHandle>;
}

export function canCreateTemp(): boolean {
  const prototype = globalThis.FileSystemFileHandle?.prototype as SyncCapableFileHandle | undefined;
  return canPage() && typeof prototype?.createSyncAccessHandle === 'function';
}

export interface TempSaveFile {
  name: string;
  handle: SyncAccessHandle;
  /** Close the handle and delete the file. Safe to call more than once. */
  dispose(): Promise<boolean>;
}

async function tempDir(create: boolean): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return await root.getDirectoryHandle(TEMP_DIR, { create });
}

export function canPage(): boolean {
  return typeof navigator.storage?.getDirectory === 'function' && typeof navigator.locks?.request === 'function';
}

/** Return the number of entries that could not yet be removed (including active parses). */
export function sweepTempFiles(): Promise<number> {
  if (!canPage()) return Promise.resolve(0);
  return navigator.locks.request(TEMP_DIR, sweepUnlocked);
}

async function sweepUnlocked(): Promise<number> {
  let dir: FileSystemDirectoryHandle;
  try { dir = await tempDir(false); }
  catch (err) {
    if (err instanceof DOMException && err.name === 'NotFoundError') return 0;
    throw err;
  }
  const names: string[] = [];
  for await (const name of dir.keys()) names.push(name);
  let remaining = 0;
  for (const name of names) {
    try { await dir.removeEntry(name); } catch (err) {
      if (!(err instanceof DOMException && err.name === 'NotFoundError')) remaining++;
    }
  }
  return remaining;
}

export function createTempSaveFile(): Promise<TempSaveFile> {
  // Prevent another tab sweeping the file between creation and acquiring its sync handle.
  return navigator.locks.request(TEMP_DIR, createUnlocked);
}

async function createUnlocked(): Promise<TempSaveFile> {
  const dir = await tempDir(true);
  const name = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10) + '.raw';
  const file = await dir.getFileHandle(name, { create: true }) as SyncCapableFileHandle;
  let handle: SyncAccessHandle;
  try {
    handle = await file.createSyncAccessHandle();
  } catch (err) {
    await dir.removeEntry(name).catch(() => {});
    throw err;
  }
  let disposed: Promise<boolean> | null = null;
  return {
    name,
    handle,
    dispose: () => disposed ??= (async () => {
      try { handle.truncate(0); } catch {}
      try { handle.close(); } catch {}
      try { await dir.removeEntry(name); return true; }
      catch (err) { return err instanceof DOMException && err.name === 'NotFoundError'; }
    })(),
  };
}
