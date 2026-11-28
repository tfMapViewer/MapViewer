import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareTransportSeams } from '../dist/node/viewer/transport-seam.js';
import { resolveLegSegments, lineLengthMetres, polylineLengthMetres } from '../dist/node/viewer/route-presentation.js';

function sample(){
  const terrain={w:8,h:8,left:0,top:64,depthDm:new Uint16Array(64).fill(20)};
  const observed={extent:'partial',xy:[36,36,52,60]};
  const estimate={method:'harbour-water-grid',xy:[4,60,52,60]};
  const leg={from:0,to:1,estimate,observed};
  const line={stops:[{},{}],legs:[leg]};
  return {terrain,doc:{lines:[line]},line,leg};
}
test('join an arrival tail using wet cells and count each portion once',()=>{
  const {terrain,doc,line,leg}=sample();
  prepareTransportSeams(doc,terrain);
  const [prefix,tail]=resolveLegSegments(leg);
  assert.deepEqual(prefix.xy,[4,60,36,36]);
  assert.equal(tail.xy,leg.observed.xy);
  assert.deepEqual(leg.estimate.xy,[4,60,52,60]);
  assert.equal(lineLengthMetres(line),polylineLengthMetres(prefix.xy)+polylineLengthMetres(tail.xy));
  assert.deepEqual(resolveLegSegments(leg,{showEstimate:false}).map(s=>s.xy),[tail.xy]);
});
test('avoid interpolating through dry cells, across mandatory stops or to an unconfirmed arrival',()=>{
  const {terrain,doc,line,leg}=sample();
  terrain.depthDm.fill(0);
  prepareTransportSeams(doc,terrain);
  assert.equal(resolveLegSegments(leg)[0].xy,leg.estimate.xy);
  terrain.depthDm.fill(20);
  line.stops[0].waypoints=[{x:20,y:60}];
  prepareTransportSeams(doc,terrain);
  assert.equal(resolveLegSegments(leg)[0].xy,leg.estimate.xy);
  delete line.stops[0].waypoints;
  leg.observed.xy[3]=42;
  prepareTransportSeams(doc,terrain);
  assert.equal(resolveLegSegments(leg)[0].xy,leg.estimate.xy);
});

test('fixed-wing approach retains departure, follows turn radius and meets recorded heading',()=>{
  const {terrain,doc,leg}=sample();
  leg.estimate={profile:'air',method:'runway-arc',turnRadiusMeters:300,xy:[0,0,100,0,10100,0,10200,20]};
  leg.observed={extent:'partial',xy:[5000,2900,5000,3000,10200,20]};
  prepareTransportSeams(doc,terrain);
  const [prefix,tail]=resolveLegSegments(leg);
  assert.deepEqual(prefix.xy.slice(0,4),[0,0,100,0]);
  assert.deepEqual(prefix.xy.slice(-2),tail.xy.slice(0,2));
  const points=[];
  for(let i=0;i<prefix.xy.length;i+=2){
    const pt=prefix.xy.slice(i,i+2);
    if(!points.length || Math.hypot(pt[0]-points.at(-1)[0],pt[1]-points.at(-1)[1])>1e-5)points.push(pt);
  }
  const [a,b]=points.slice(-2);
  assert.ok(Math.abs(Math.atan2(b[0]-a[0],b[1]-a[1]))<0.05);
  for(let i=2;i<points.length;i++){
    const [a,b,c]=points.slice(i-2,i+1);
    const dx=b[0]-a[0],dy=b[1]-a[1],ex=c[0]-b[0],ey=c[1]-b[1];
    const cross=Math.abs(dx*ey-dy*ex);
    if(cross>1e-6)assert.ok(Math.hypot(dx,dy)*Math.hypot(ex,ey)*Math.hypot(dx+ex,dy+ey)/(2*cross)>299.9);
  }
});
test('near-complete helicopter flight uses two short pad connectors and retains partial provenance',()=>{
  const {terrain,doc,leg,line}=sample();
  leg.estimate={profile:'helicopter',method:'helipad-curve',xy:[0,0,800,0,2000,0]};
  leg.observed={extent:'partial',xy:[1,0,1100,500,2000,1]};
  prepareTransportSeams(doc,terrain);
  const parts=resolveLegSegments(leg);
  assert.deepEqual(parts.map(s=>s.kind),['estimate','observed','estimate']);
  assert.deepEqual(parts[0].xy,[0,0,1,0]);
  assert.deepEqual(parts[2].xy,[2000,1,2000,0]);
  assert.equal(lineLengthMetres(line),polylineLengthMetres(leg.observed.xy)+2);
  assert.deepEqual(resolveLegSegments(leg,{showEstimate:false}).map(s=>s.xy),[leg.observed.xy]);
});
test('midair helicopter arrival keeps the pad departure and joins the observed tail',()=>{
  const {terrain,doc,leg}=sample();
  leg.estimate={profile:'helicopter',method:'helipad-curve',xy:[0,0,1,0,875,0,900,10,2000,300]};
  leg.observed={extent:'partial',xy:[1400,400,1410,420,2000,300]};
  prepareTransportSeams(doc,terrain);
  const [prefix,tail]=resolveLegSegments(leg);
  assert.deepEqual(prefix.xy.slice(0,6),leg.estimate.xy.slice(0,6));
  assert.deepEqual(prefix.xy.slice(-2),tail.xy.slice(0,2));
});

test('short flight trims at the first matching directed projection before the longest runway',()=>{
  const {terrain,doc,leg,line}=sample();
  leg.estimate={profile:'air',method:'runway-arc',turnRadiusMeters:330,xy:[0,0,100,0,700,0,1100,0,2300,0,2350,0]};
  leg.observed={extent:'partial',xy:[850,0,950,0,2350,0]};
  prepareTransportSeams(doc,terrain);
  assert.deepEqual(resolveLegSegments(leg)[0].xy,[0,0,100,0,700,0,850,0]);
  assert.equal(lineLengthMetres(line),2350);
  leg.observed.xy=[850,15,950,15,2350,0];
  prepareTransportSeams(doc,terrain);
  assert.equal(resolveLegSegments(leg)[0].xy,leg.estimate.xy);
});

test('history displayed underneath partial observed geometry counts distance just once',()=>{
  const {terrain,doc,leg,line}=sample();
  leg.estimate={profile:'air',method:'runway-arc',turnRadiusMeters:330,xy:[0,0,100,0,3000,0,3100,0]};
  leg.observed={extent:'partial',xy:[100,0,200,0,3100,0]};
  leg.history={method:'history',date:'1960-01-01',sourceHash:'h',xy:leg.estimate.xy.slice()};
  prepareTransportSeams(doc,terrain);
  assert.equal(lineLengthMetres(line,{showEstimate:false,showHistory:true}),3100);
  assert.equal(lineLengthMetres(line,{showEstimate:false,showHistory:false}),3000);
  assert.equal(lineLengthMetres(line,{showEstimate:true,showHistory:true}),3100);
});

test('overlapping same-direction runway uses the traversal followed by the observed arrival',()=>{
  const {terrain,doc,leg,line}=sample();
  leg.estimate={method:'runway-arc',turnRadiusMeters:330,xy:[0,0,1000,0,2000,0,2000,2000,0,2000,0,0,1000,0,1100,100]};
  leg.observed={extent:'partial',xy:[500,0,1000,0,1100,100]};
  prepareTransportSeams(doc,terrain);
  assert.deepEqual(resolveLegSegments(leg)[0].xy,[0,0,1000,0,2000,0,2000,2000,0,2000,0,0,500,0]);
  assert.equal(lineLengthMetres(line),polylineLengthMetres(leg.estimate.xy));
  // Neither traversal follows this subsequent detour. Keep the independent sources.
  leg.observed.xy=[500,0,700,0,700,400,1100,100];
  prepareTransportSeams(doc,terrain);
  assert.equal(resolveLegSegments(leg)[0].xy,leg.estimate.xy);
  // A tail can also start on the first traversal and include the full circuit.
  leg.observed.xy=[500,0,750,0,...leg.estimate.xy.slice(2)];
  prepareTransportSeams(doc,terrain);
  assert.deepEqual(resolveLegSegments(leg)[0].xy,[0,0,500,0]);
});
