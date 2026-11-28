import { PAGE, type RawStore } from './raw-store.ts';

// A component allocation starts with type, free count, free slots, and row count.
// Index candidates in one forward pass over OPFS. The component reader still checks
// every free slot and the shape of the rows before accepting a table.
export function componentPositions(store: RawStore, counts: Map<number, number>,
  word: (at: number) => number, hits: (byte: number, from: number, to: number) => Iterable<number>, groundType?: number) {
  type Bucket = {page: number; offsets: number[] | null};
  const index = new Map<number, Bucket[]>();
  const live = new Uint32Array(256);
  for (const [type, count] of counts) if (type < live.length) live[type] = count;
  let indexedPages = 0;
  function indexPage(pg: number, page: Uint8Array,
    building?: (offset:number, parcels:number)=>void, parcelCountOffset=17) {
    if (pg !== indexedPages) throw new Error('Component pages out of order');
    indexedPages++;
    const base = pg * PAGE, length = Math.min(page.length, store.size - base);
    const view = new DataView(page.buffer, page.byteOffset, length);
    const read = (i: number) => i + 4 <= length ? view.getUint32(i, true) : word(base + i);
    for (let next = 0; next < length && base + next + 12 <= store.size;) {
      const i = next, type = read(i);
      // A one-byte component type is followed by three zero bytes. Step to
      // the last nonzero byte of this word, the next possible type start.
      if (type >>> 24) next += 3;
      else if (type >>> 16) next += 2;
      else if (type >>> 8) next++;
      else next += 4;
      // A placed-building record has the same four-byte tag at offset 8.
      // Feed both consumers while this page and the tag are already in hand.
      const p = base + i - 8;
      if (building && type > 0 && type <= 4 && p >= 0 && p + 21 <= store.size) {
        const parcels = read(i + parcelCountOffset - 8);
        if (parcels > 0 && parcels <= 4 && (parcelCountOffset === 16 || (read(i+8)&255) <= 1)) building(p, parcels);
      }
      if (!type || type > 255 || !live[type]) continue;
      record(i,type,type,4);
      if(type===groundType && base+i+20<=store.size) record(i,type,~type,12);
    }
    function record(i:number, type:number, slot:number, prefix:number) {
      const free = read(i + prefix), n = live[type] + free, count = i + prefix + 4 + 4 * free;
      if (base + count + 4 + n * 4 > store.size) return;
      // Never seek ahead on disk during indexing. Cross-page candidates are
      // verified later, or rejected by these necessary free-list conditions.
      if (count + 4 <= length && view.getUint32(count, true) !== n) return;
      if (free && read(i + prefix + 4) >= n) return;
      if (free > 1 && (read(i + prefix + 8) >= n || read(i + prefix + 8) === read(i + prefix + 4))) return;
      let pages = index.get(slot);
      if (!pages) index.set(slot, pages = []);
      let last = pages.at(-1);
      if (last?.page !== pg) pages.push(last = {page: pg, offsets: []});
      if (last.offsets) {
        if (last.offsets.length === 128) last.offsets = null;
        else last.offsets.push(base + i);
      }
    }
  }
  function* positions(type: number, ground = false) {
    if (type === 0 || type > 255) {
      yield* hits(type & 255, 0, store.size);
      return;
    }
    while (indexedPages < store.pageCount) indexPage(indexedPages, store.page(indexedPages)!);
    for (const {page, offsets} of index.get(ground ? ~type : type) || []) {
      if (offsets) yield* offsets;
      else yield* hits(type & 255, page * PAGE, Math.min(store.size, (page + 1) * PAGE));
    }
  }
  return Object.assign(positions, {indexPage});
}
