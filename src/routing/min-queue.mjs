// Dijkstra's frontier. Equal costs retain the same heap comparison order as
// the replayed solver, including choosing the left child on a tie.
export class MinQueue {
  entries = [];

  get length() { return this.entries.length; }

  push(item) {
    const entries = this.entries;
    let index = entries.length;
    entries.push(item);
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (entries[parent].cost <= item.cost) break;
      entries[index] = entries[parent];
      index = parent;
    }
    entries[index] = item;
  }

  pop() {
    const entries = this.entries;
    const result = entries[0];
    const last = entries.pop();
    if (!entries.length) return result;
    let index = 0;
    while (2 * index + 1 < entries.length) {
      let child = 2 * index + 1;
      if (child + 1 < entries.length && entries[child + 1].cost < entries[child].cost) child++;
      if (last.cost <= entries[child].cost) break;
      entries[index] = entries[child];
      index = child;
    }
    entries[index] = last;
    return result;
  }
}
