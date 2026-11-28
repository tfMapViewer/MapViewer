// Resolve the compact Rust answer against the reader's forward edge table.
// Lane-pair transitions intentionally connect different lane nodes.
export function resolveLandPath(keys,edgeAt){
  if(keys==null)return null;
  const result=[];
  for(const key of keys){
    if(!Number.isSafeInteger(key)||key===0)throw new RangeError('Invalid directed edge key');
    const packed=Math.abs(key)-1;
    const edge=edgeAt(Math.floor(packed/65536),packed%65536);
    if(!edge)throw new RangeError('Missing edge for this network');
    const reverse=key<0;
    const from=reverse?edge.to:edge.from, to=reverse?edge.from:edge.to;
    result.push({...edge,from,to,reverse,...(result.length&&result.at(-1).to!==from?{laneGap:true}:{})});
  }
  return result;
}
