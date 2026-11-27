// Decompressed save bytes, addressed as fixed-size pages.
// The memory store keeps every page resident (the original behaviour). The OPFS store
// (browser workers only) writes pages to a private temporary file while
// decompressing and keeps a bounded LRU cache of pages for the synchronous parser.

export const PAGE = 1 << 22;

export class StoreError extends Error {
  readonly operation: 'read' | 'write';
  constructor(operation: 'read' | 'write', cause?: unknown) {
    super('Temporary storage ' + operation + ' failed', { cause });
    this.operation = operation;
  }
}

export interface RawStoreStats {
  kind: 'memory' | 'opfs';
  pageBytes: number;
  cachePages: number;
  /** Bytes written to the backing file (OPFS) or kept in pages (memory). */
  storedBytes: number;
  writeCalls: number;
  readCalls: number;
  readBytes: number;
  cacheHits: number;
  cacheMisses: number;
  peakCachedPages: number;
}

export interface RawStore {
  /** Observe each completed backing page synchronously, in write order. */
  observePages?(observer: (page: Uint8Array) => void): void;
  readonly size: number;
  readonly pageCount: number;
  append(src: Uint8Array): void;
  /** Flush pending writes once decompression is complete. */
  finish(): void;
  /** A full-length page (zero padded after the end of the data) or undefined past the end. */
  page(index: number): Uint8Array | undefined;
  stats(): RawStoreStats;
}

export function memoryStore(): RawStore {
  const pages: Uint8Array[] = [];
  let size = 0;
  return {
    get size() { return size; },
    get pageCount() { return pages.length; },
    append(src) {
      for (let i = 0; i < src.length;) {
        const page = Math.floor(size / PAGE), offset = size % PAGE;
        if (!pages[page]) pages[page] = new Uint8Array(PAGE);
        const n = Math.min(src.length - i, PAGE - offset);
        pages[page].set(src.subarray(i, i + n), offset);
        i += n; size += n;
      }
    },
    finish() {},
    page: index => pages[index],
    stats: () => ({
      kind: 'memory', pageBytes: PAGE, cachePages: pages.length, storedBytes: pages.length * PAGE,
      writeCalls: 0, readCalls: 0, readBytes: 0, cacheHits: 0, cacheMisses: 0, peakCachedPages: pages.length,
    }),
  };
}

/** Minimal subset of FileSystemSyncAccessHandle used by the paged store. */
export interface SyncFile {
  read(buffer: Uint8Array, options: { at: number }): number;
  write(buffer: Uint8Array, options: { at: number }): number;
  flush?(): void;
}

// Pages are written once, in order, while decompressing. Evicted pages are never reused,
// because the parser's scanning loops may still hold a reference to the page they iterate.
export function pagedFileStore(file: SyncFile, cachePages = 16): RawStore {
  if (!Number.isSafeInteger(cachePages) || cachePages < 2) throw new RangeError('cachePages must be an integer of at least 2');
  let onPage: ((page: Uint8Array) => void) | undefined;
  const cache = new Map<number, Uint8Array>();
  let size = 0, pending = new Uint8Array(PAGE), pendingPage = 0, finished = false;
  const s: RawStoreStats = {
    kind: 'opfs', pageBytes: PAGE, cachePages, storedBytes: 0,
    writeCalls: 0, readCalls: 0, readBytes: 0, cacheHits: 0, cacheMisses: 0, peakCachedPages: 0,
  };
  function writeAll(buffer: Uint8Array, at: number): void {
    for (let done = 0; done < buffer.length;) {
      let n: number;
      try { n = file.write(done ? buffer.subarray(done) : buffer, { at: at + done }); }
      catch (cause) { throw new StoreError('write', cause); }
      s.writeCalls++;
      if (!Number.isSafeInteger(n) || n <= 0 || n > buffer.length - done) throw new StoreError('write');
      done += n;
    }
    onPage?.(buffer);
    s.storedBytes = Math.max(s.storedBytes, at + buffer.length);
  }
  function remember(index: number, page: Uint8Array): void {
    cache.delete(index);
    cache.set(index, page);
    while (cache.size > cachePages) cache.delete(cache.keys().next().value!);
    s.peakCachedPages = Math.max(s.peakCachedPages, cache.size);
  }
  return {
    get size() { return size; },
    observePages(observer) { onPage = observer; },
    get pageCount() { return Math.ceil(size / PAGE); },
    append(src) {
      if (finished) throw new Error('store already finished');
      for (let i = 0; i < src.length;) {
        const offset = size % PAGE, n = Math.min(src.length - i, PAGE - offset);
        pending.set(src.subarray(i, i + n), offset);
        i += n; size += n;
        if (size % PAGE === 0) {
          writeAll(pending, pendingPage * PAGE);
          pendingPage++;
          pending.fill(0);
        }
      }
    },
    finish() {
      if (finished) return;
      finished = true;
      const tail = size % PAGE;
      if (tail) {
        writeAll(pending.subarray(0, tail), pendingPage * PAGE);
        remember(pendingPage, pending); // already zero padded
      }
      try { file.flush?.(); } catch (cause) { throw new StoreError('write', cause); }
      pending = new Uint8Array(0);
    },
    page(index) {
      if (!finished) throw new Error('store not finished');
      if (!(index >= 0 && index * PAGE < size)) return undefined;
      const hit = cache.get(index);
      if (hit) {
        s.cacheHits++;
        if (cache.size > 1) remember(index, hit);
        return hit;
      }
      s.cacheMisses++;
      const page = new Uint8Array(PAGE), want = Math.min(PAGE, size - index * PAGE);
      for (let done = 0; done < want;) {
        let n: number;
        try { n = file.read(page.subarray(done, want), { at: index * PAGE + done }); }
        catch (cause) { throw new StoreError('read', cause); }
        s.readCalls++;
        if (!Number.isSafeInteger(n) || n <= 0 || n > want - done) throw new StoreError('read');
        done += n; s.readBytes += n;
      }
      remember(index, page);
      return page;
    },
    stats: () => ({ ...s }),
  };
}
