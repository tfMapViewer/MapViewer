import { edgeKey as packEdgeKey } from '../shared/network-facts.ts';
import { AIR_MODES, FREE_MODES } from '../shared/route-data.ts';
import {MinQueue} from './min-queue.mjs';

export const isFreeTransport = modes => !!(modes & FREE_MODES) && !(modes & ~FREE_MODES);
const edgeKey = e => packEdgeKey(e.entity, e.index);

function pointsFor(steps,point) {
  const xy=[];
  for(const {e,reverse} of steps){
    const count=e.kind?Math.min(256,Math.max(2,Math.ceil(e.len/12))):1;
    for(let i=0;i<=count;i++){
      const p=point(e,reverse?1-i/count:i/count);
      if(!p.every(Number.isFinite))return null;
      if(!i && xy.length && Math.hypot(p[0]-xy.at(-2),p[1]-xy.at(-1))>2)return null;
      if(!xy.length || p[0]!==xy.at(-2) || p[1]!==xy.at(-1))xy.push(...p);
    }
  }
  return xy;
}

export function freeTerminals({groups,terminals,networks,point,strips}) {
  if(!strips.length)return ()=>[];
  const reserved=new Set(strips.flatMap(s=>s.edges.filter(e=>e.modes&AIR_MODES).map(edgeKey)));
  const graph=new Map();
  function add(node,step){
    if(!graph.has(node))graph.set(node,[]);
    graph.get(node).push(step);
  }
  for(const net of networks.values()) for(const e of net){
    if(!e || !(e.modes&FREE_MODES) || reserved.has(edgeKey(e)))continue;
    add(e.from,{e,reverse:false});add(e.to,{e,reverse:true});
  }
  const cache=new Map();
  return function candidates(stop,mode,arrival){
    const node=terminals.get(groups.get(stop.id)?.[stop.station])?.[stop.terminal];
    if(node===undefined)return [];
    const key=[node,mode,arrival].join('/');
    if(cache.has(key))return cache.get(key);
    const best=new Map([[node,0]]),prev=new Map(),queue=new MinQueue();
    queue.push({node,cost:0});
    while(queue.length){
      const current=queue.pop();
      if(current.cost!==best.get(current.node))continue;
      for(const step of graph.get(current.node)||[]){
        const {e,reverse}=step;
        if(!(e.modes&mode) || (e.forwardOnly && (arrival?!reverse:reverse)))continue;
        const dest=reverse?e.from:e.to,cost=current.cost+e.len;
        if(cost>=(best.get(dest)??Infinity))continue;
        prev.set(dest,{step,node:current.node});best.set(dest,cost);queue.push({node:dest,cost});
      }
    }
    const out=[];
    for(const strip of strips){
      if(strip.role!==(arrival?0:1) || !best.has(strip.node) || !strip.edges.every(e=>e.modes&mode))continue;
      const taxi=[];
      for(let n=strip.node;n!==node;){const entry=prev.get(n);taxi.push(entry.step);n=entry.node}
      const surface=taxi.length?pointsFor(taxi.reverse(),point):stop.platform?.slice();
      if(!surface || surface.length<2)continue;
      let end=surface.slice(-2),near=surface.slice(-4,-2),stripLength=0;
      if(mode&AIR_MODES){
        // The named landing node can lie beyond the referenced pavement.
        // Choose the far runway end from that exact node, including displaced exits.
        const tips=strip.edges.flatMap(e=>[point(e,0),point(e,1)]);
        const gate=end;
        end=tips.reduce((far,p)=>Math.hypot(p[0]-gate[0],p[1]-gate[1])>Math.hypot(far[0]-gate[0],far[1]-gate[1])?p:far,gate);
        near=gate;stripLength=Math.hypot(end[0]-gate[0],end[1]-gate[1]);surface.push(...end);
      }
      const dx=end[0]-near[0],dy=end[1]-near[1],norm=Math.hypot(dx,dy);
      const heading=norm>1e-8?[dx/norm,dy/norm]:null;
      out.push({surface,end,heading,taxiLength:best.get(strip.node),stripLength,gate:strip.node});
    }
    cache.set(key,out);return out;
  };
}
