import { edgeKey } from '../shared/network-facts.ts';
import { STREET_MODES } from '../shared/route-data.ts';
// Pack directed rows in the same adjacency order as the reader. Opposite-lane
// indices refer to the unsigned edge entity; -1 means there is no partner.
export function packStreet(graph,networks,terminals,streets){
  const words=[];
  for(const edges of graph.values())for(const e of edges){
    if(!(e.modes & STREET_MODES))continue;
    words.push(edgeKey(e.entity, e.index)*(e.reverse?-1:1),e.from,e.to,e.modes,e.len,e.speed,
      Number(terminals.has(e.from)&&!streets.has(e.entity)),networks.get(e.entity).opposite[e.index]??-1);
  }
  return Float64Array.from(words);
}
