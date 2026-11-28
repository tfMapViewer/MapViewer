import { HELI_MODES, RAIL_MODES, STREET_MODES, WATER_MODES } from '../shared/route-data.ts';
import {packFree,packWaterQuery} from './free-input.mjs';
// One instance owns one network and can answer many directed queries.
export async function openRoutingMap(bytes,{railRows,streetRows,water}){
  const shared=await session(bytes);
  return {
    rail:railRows?land(shared,railRows,0):undefined,
    street:streetRows?land(shared,streetRows,1):undefined,
    free:free(shared,water),
  };
}
async function session(bytes) {
  const instantiated=await WebAssembly.instantiate(bytes,{});
  const api=(instantiated.instance ?? instantiated).exports;
  function write(values){
    const ptr=api.buffer_resize(values.length);
    if(!ptr && values.length)throw new RangeError('Wasm allocation failed');
    new Float64Array(api.memory.buffer,ptr,values.length).set(values);
  }
  function read(count){
    if(count===-2)throw new RangeError('Invalid routing input');
    if(count===-1)return null;
    return Array.from(new Float64Array(api.memory.buffer,api.result_ptr(),count));
  }
  return {api,write,read};
}
function land({api,write,read}, rows, kind) {
  write(rows);
  if(!api.network_load(kind))throw new TypeError('Invalid routing graph');
  return {find(start,end,mode,waypoints=[],multiple=true){
    if(!Number.isInteger(mode)||mode<=0||mode>65535||(mode & (kind===0?RAIL_MODES:STREET_MODES))!==mode)throw new TypeError('Incompatible transport mode');
    write(waypoints);
    return read(api.route_find(start,end,mode,multiple));
  }};
}

function free({api,write,read},grid){
  if(grid){
    const {w,h,left,top,bits}=grid;
    const ptr=api.water_buffer(bits.length);
    if(!ptr && bits.length)throw new RangeError('Wasm allocation failed');
    new Uint8Array(api.memory.buffer,ptr,bits.length).set(bits);
    if(!api.water_load(w,h,left,top))throw new TypeError('Invalid water grid');
  }
  function calculate(words){
    if(!words)return null;
    write(words);
    return read(api.free_find());
  }
  return {calculate,find(mode,starts,ends,via=[],radius,departure){
    const result=calculate(packFree(mode,starts,ends,via,radius,departure));
    if(!result)return null;
    const ship=!!(mode&WATER_MODES),heli=!!(mode&HELI_MODES);
    return {profile:ship?'water':heli?'helicopter':'air',
      method:ship?'harbour-water-grid':heli?'helipad-curve':'runway-arc',
      gates:result.slice(0,2),xy:result.slice(2),
      ...(!ship&&!heli?{turnRadiusMeters:radius??(mode&512?595:330),radiusSource:radius?'other-leg':'default'}:{}),
      ...(heli&&Number.isFinite(departure)?{departureMeters:departure,departureSource:'other-leg'}:{})};
  },waterPath(anchors,exact=false){
    const result=calculate(packWaterQuery(anchors,exact));
    return result?{method:'water-grid',xy:result.slice(anchors.length),anchorGapMeters:result.slice(0,anchors.length),
      ...(exact?{exactAnchors:true}:{})}:null;
  }};
}
