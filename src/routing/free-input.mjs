export function packWater(terrain){
  const {w,h,depthDm,left,top}=terrain??{};
  if(!Number.isInteger(w)||!Number.isInteger(h)||w<=0||h<=0||w%4||h%4||!Number.isFinite(left)||!Number.isFinite(top)||depthDm?.length!==w*h)return null;
  const bits=new Uint8Array(Math.ceil(w*h/8));
  for(let i=0;i<depthDm.length;i++)if(depthDm[i]>=10)bits[i>>3]|=1<<(i%8);
  return {w,h,left,top,bits};
}
export function packFree(mode,starts,ends,via=[],radius,departure){
  if(via.some(w=>!Number.isFinite(w.x)||!Number.isFinite(w.y)))return null;
  const words=[0,mode,radius??-1,departure??-1,via.length];
  for(const p of via)words.push(p.x,p.y);
  for(const gates of [starts,ends]){
    words.push(gates.length);
    for(const g of gates){
      words.push(g.gate,...g.end,Number(!!g.heading));
      if(g.heading)words.push(...g.heading);
      words.push(g.taxiLength,g.stripLength,g.surface.length/2);
      for(const v of g.surface)words.push(v);
    }
  }
  return words;
}
export const packWaterQuery=(points,exact=false)=>[1,Number(exact),points.length,...points.flat()];
