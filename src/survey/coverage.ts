import { whole } from "../fields/measurements.js";
import type { Origin, Survey } from "../archive/intake.js";
import { Registry, distinct } from "./registry.js";
import { interval, interpret } from "./readings.js";

type Request={field:number; channel:number; from:number; to:number; step:number; require:number};
type Bucket={start:number; end:number; accepted:number; rejected:number; minimum:number|null; maximum:number|null;
  total:number; status:"complete"|"missing"; proof:Origin[]};

export function request(input:Request) {
  whole(input.field,1,4096,"survey field");
  whole(input.channel,1,16,"survey channel");
  interval(input.from,input.to);
  whole(input.step,1,input.to-input.from,"inspection step");
  whole(input.require,1,500,"readings required per interval");
  if (Math.ceil((input.to-input.from)/input.step)>500) throw new RangeError("too many intervals in request");
  return input;
}

export function coverage(survey:Survey, raw:Request) {
  const r=request(raw);
  const registry=new Registry(survey);
  const out=interpret(survey,registry,r.from,r.to);
  const periods:Bucket[]=[];
  for (let start=r.from;start<r.to;start+=r.step) {
    periods.push({start,end:Math.min(r.to,start+r.step),accepted:0,rejected:0,minimum:null,maximum:null,total:0,status:"missing",proof:[]});
  }
  const point=(time:number)=>periods[Math.floor((time-r.from)/r.step)];
  for (const row of out.accepted) {
    if (row.field!==r.field || row.channel!==r.channel) continue;
    const bin=point(row.reading.time);
    bin.accepted++;
    bin.total+=row.value;
    bin.minimum=bin.minimum===null ? row.value : Math.min(bin.minimum,row.value);
    bin.maximum=bin.maximum===null ? row.value : Math.max(bin.maximum,row.value);
    bin.proof.push(...row.proof);
  }
  for (const row of out.rejected) {
    const membership=registry.membership(row.serial,row.time);
    if (membership.known && membership.field===r.field && membership.channel===r.channel) {
      const bin=point(row.time);
      bin.rejected++;
      bin.proof.push(...row.proof);
    }
  }
  for (const bin of periods) {
    bin.status=bin.accepted>=r.require ? "complete" : "missing";
    bin.proof=distinct(bin.proof);
  }
  return {request:r,periods,complete:periods.every(x=>x.status==="complete"),sourceProblems:survey.reports.reduce((sum,x)=>sum+x.issues.length,0)};
}

export function contrast(before:Survey, after:Survey, query:Request) {
  const a=coverage(before,query);
  const b=coverage(after,query);
  const changed=[];
  for (const [i,period] of b.periods.entries()) {
    const old=a.periods[i];
    if (period.status===old.status && period.accepted===old.accepted && period.total===old.total
      && period.rejected===old.rejected) continue;
    changed.push({start:period.start,end:period.end,old:{readings:old.accepted,total:old.total,status:old.status},
      updated:{readings:period.accepted,total:period.total,status:period.status},proof:distinct([...old.proof,...period.proof])});
  }
  return {request:query,before:a.complete,after:b.complete,changed};
}
