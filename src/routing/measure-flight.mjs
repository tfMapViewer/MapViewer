const dist = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1]);
export function otherLegRadius(records,destination,readRadius){
  const radii=[];
  for(const journey of records){
    if(!journey.freeSpace || journey.dest===destination)continue;
    const arcs=journey.edges.filter(e=>e.entity===undefined && e.kind===1);
    if(!arcs.length)continue;
    const r=Math.abs(readRadius(arcs[0]));
    if(Number.isFinite(r) && r>0 && arcs.every(e=>Math.abs(Math.abs(readRadius(e))-r)<1))radii.push(r);
  }
  radii.sort((a,b)=>a-b);
  return radii.length?radii[Math.floor((radii.length-1)/2)]:undefined;
}

// The first free edge after a helipad can be a long horizontal departure.
// Exclude the target and paths that start in flight or already on the curved part.
export function otherLegDeparture(records,destination,point){
  const lengths=[];
  for(const journey of records){
    if(!journey.freeSpace || journey.dest===destination)continue;
    const i=journey.edges.findIndex(e=>e.entity===undefined);
    if(i<1)continue;
    const e=journey.edges[i],next=journey.edges[i+1];
    if(e.kind!==0 || next?.kind!==2 || next.entity!==undefined)continue;
    const length=dist(point(e,0),point(e,1));
    if(Number.isFinite(length) && length>0)lengths.push(length);
  }
  lengths.sort((a,b)=>a-b);
  return lengths.length?lengths[Math.floor((lengths.length-1)/2)]:undefined;
}
