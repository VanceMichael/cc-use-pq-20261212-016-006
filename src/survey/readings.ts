import { MAX_TIME, whole, type Reading } from "../fields/measurements.js";
import { distinct, Registry } from "./registry.js";
import type { Origin, Survey } from "../archive/intake.js";

type Accepted = { reading:Reading; value:number; field:number; channel:number; proof:Origin[] };
type Rejected = { serial:number; time:number; ordinal:number; reason:string; proof:Origin[] };
export function interval(start:number,end:number) {
  whole(start,0,MAX_TIME-1,"inspection starts");
  whole(end,start+1,MAX_TIME,"inspection ends");
  return {start,end};
}

export function interpret(survey:Survey, registry:Registry, from:number,to:number) {
  interval(from,to);
  const groups=new Map<string,{data:Reading;proof:Origin[]}>();
  const disagreements=new Set<string>();
  for (const {row,origin} of survey.records) {
    if (row.kind!=="reading" || row.time<from || row.time>=to) continue;
    const k=[row.serial,row.time,row.ordinal].join(":");
    const saved=groups.get(k);
    if (!saved) {
      groups.set(k,{data:row,proof:[origin]});
    } else {
      saved.proof.push(origin);
      if (saved.data.raw!==row.raw || saved.data.version!==row.version) disagreements.add(k);
    }
  }
  const accepted:Accepted[]=[];
  const rejected:Rejected[]=[];
  const observations=[...groups].sort(([,a],[,b])=>a.data.time-b.data.time || a.data.serial-b.data.serial || a.data.ordinal-b.data.ordinal);
  for (const [key,item] of observations) {
    const {serial,time,ordinal,version,raw}=item.data;
    const note=(reason:string,proof:Origin[])=>rejected.push({serial,time,ordinal,reason,proof});
    const proof=distinct(item.proof);
    if (disagreements.has(key)) {
      note("measurement copies disagree",proof);
      continue;
    }
    const where=registry.membership(serial,time);
    if (!where.known) {
      note(where.reason,distinct([...proof,...where.sources]));
      continue;
    }
    const measure=registry.calibration(serial,version,time);
    const sources=distinct([...proof,...where.sources,...measure.sources]);
    if (!measure.known) {
      note(measure.reason,sources);
      continue;
    }
    if (raw<measure.data.low || raw>measure.data.high) {
      note("raw reading outside the verified calibration range",sources);
      continue;
    }
    const value=(raw-measure.data.zero)*measure.data.gain;
    accepted.push({reading:item.data,value,field:where.field,channel:where.channel,proof:sources});
  }
  return {from,to,accepted,rejected};
}
