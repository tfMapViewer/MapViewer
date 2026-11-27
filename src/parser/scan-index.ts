import type { RawStore } from './raw-store.ts';

// Only negative results skip a page. The parser still validates each candidate in stream order.
export class SavePageIndex<T extends string = string> {
  private readonly anchors: readonly T[];
  private readonly masks: number[] = [];

  constructor(anchors: readonly T[]) {
    if (anchors.length > 31) throw new RangeError('SavePageIndex supports at most 31 anchors');
    this.anchors = [...anchors];
  }

  add(page: Uint8Array): void {
    let mask = 0;
    for (let bit = 0; bit < this.anchors.length; bit++) {
      const anchor = this.anchors[bit], first = anchor.charCodeAt(0);
      for (let at = page.indexOf(first); at >= 0; at = page.indexOf(first, at + 1)) {
        let j = 1;
        while (j < anchor.length && at + j < page.length && page[at + j] === anchor.charCodeAt(j)) j++;
        // A matching prefix at the page end may continue on the next page.
        if (j === anchor.length || at + j === page.length) {
          mask |= 1 << bit;
          break;
        }
      }
    }
    this.masks.push(mask);
  }

  mayContain(page: number, anchor: T): boolean {
    const bit = this.anchors.indexOf(anchor);
    return bit < 0 || (this.masks[page] & (1 << bit)) !== 0;
  }
}

export function indexWrittenPages<T extends string>(store: RawStore, anchors: readonly T[]): SavePageIndex<T> | undefined {
  if (!store.observePages) return undefined;
  const index = new SavePageIndex(anchors);
  store.observePages(page => index.add(page));
  return index;
}
