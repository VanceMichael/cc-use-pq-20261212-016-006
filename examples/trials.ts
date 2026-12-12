import { type Calibration, type Device, type Handoff, type Reading, type Record } from "../src/fields/measurements.js";
import { writeJournal, type Edition } from "../src/archive/journal.js";
import { collect, type Arrived, type Origin } from "../src/archive/intake.js";

export const thermometer:Device={kind:"device",serial:71,field:11,channel:2,starts:100,ends:200};
export const ground:Device={kind:"device",serial:72,field:11,channel:2,starts:100,ends:200};
export const robot:Device={kind:"device",serial:73,field:13,channel:3,starts:100,ends:200};
export const first:Calibration={kind:"calibration",serial:71,version:1,starts:100,gain:3,zero:5,low:-100,high:100};
export const second:Calibration={...first,version:2,starts:125,gain:2,zero:0};
export const moved:Handoff={kind:"handoff",serial:71,time:130,oldField:11,newField:12};
export const water:Calibration={...first,serial:72,version:1,gain:2,zero:0};
export const meter:Calibration={...water,serial:73,gain:1};
export function reading(serial:number,time:number,raw:number,version=1,ordinal=1):Reading {
  return {kind:"reading",serial,time,raw,version,ordinal};
}

export function archive(extra:Record[]=[]) {
  const identity=writeJournal(21,1,[{sequence:1,rows:[thermometer,ground,robot]},
    {sequence:3,rows:[first,second,water,meter,moved]}]);
  const records=[reading(71,105,20),reading(72,105,23),reading(71,115,22),reading(72,115,24),
    reading(71,125,27,2),reading(72,125,25),reading(73,118,29)];
  const samples=writeJournal(22,2,[{sequence:4,rows:records},
    {sequence:5,rows:[reading(71,135,30,2),reading(71,145,31,2)]}]);
  const sources:Arrived[]=[{source:"Registry",bytes:identity},{source:"Samples",bytes:samples}];
  if (extra.length) sources.push({source:"Revision",bytes:writeJournal(26,2,[{sequence:1,rows:extra}])});
  return sources;
}
export const north={field:11,channel:2,from:100,to:130,step:10,require:2};
export const south={field:12,channel:2,from:130,to:150,step:10,require:1};
export function results(extra:Record[]=[]){ return collect(archive(extra)); }

export function proof(inputs:Arrived[]) {
  return async (item:Origin)=>{
    const row=inputs.find(file=>file.source===item.source);
    return row && item.end<=row.bytes.length ? row.bytes.subarray(item.begin,item.end) : null;
  };
}

export function sheet(source:string, current:Record[], edition:Edition=2) {
  return {source,bytes:writeJournal(91,edition,[{sequence:1,rows:current}])};
}
