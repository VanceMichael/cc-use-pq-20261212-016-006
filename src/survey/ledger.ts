import { whole, MAX_TIME } from "../fields/measurements.js";
import type { Origin, Survey } from "../archive/intake.js";
import { Registry, distinct } from "./registry.js";
import { interval, interpret } from "./readings.js";

export function auditDevices(input:Survey, at:number, limit:number) {
  whole(at,0,MAX_TIME,"audit time");
  whole(limit,1,250,"audit result count");
  const registry=new Registry(input);
  const devices=new Set(input.records.map(row=>row.row.serial));
  const findings=[];
  const counts={registered:0,conflicting:0,inactive:0};
  for (const serial of [...devices].sort((a,b)=>a-b)) {
    const membership=registry.membership(serial,at);
    if (membership.known) {
      counts.registered++;
      continue;
    }
    if (registry.conflictingDevices.has(serial)) counts.conflicting++;
    else counts.inactive++;
    if (findings.length<limit) findings.push({serial,reason:membership.reason,origins:membership.sources});
  }
  return {at,total:devices.size,counts,findings,omitted:devices.size-counts.registered-findings.length};
}

export function operation(registry:Registry,serial:number,start:number,end:number) {
  interval(start,end);
  whole(serial,1,65535,"device");
  const facts=registry.chronology(serial);
  if (!facts.found) return {found:false as const,proof:facts.proof};
  const cuts=new Set([start,end]);
  function cut(value:number) {
    if (value>start && value<end) cuts.add(value);
  }
  cut(facts.start.data.starts);
  cut(facts.start.data.ends);
  for (const choices of facts.moves) cut(choices[0].data.time);
  const checkpoints=[...cuts].sort((a,b)=>a-b);
  const intervals=checkpoints.slice(0,-1).map((from,i)=>({
    from,to:checkpoints[i+1],decision:registry.membership(serial,from),
  }));
  return {found:true as const,serial,start,end,intervals};
}

export function traceDevice(input:Survey, serial:number, start:number, end:number, maximum:number) {
  whole(serial,1,65535,"device");
  whole(maximum,1,500,"observation limit");
  const registry=new Registry(input);
  const data=interpret(input,registry,start,end);
  const successful=data.accepted.filter(item=>item.reading.serial===serial);
  const failed=data.rejected.filter(item=>item.serial===serial);
  const sequence: {time:number;ordinal:number;sample:{field:number;value:number;version:number}|null;failure:string|null;proof:Origin[]}[] = successful.map(item=>({time:item.reading.time,ordinal:item.reading.ordinal,
    sample:{field:item.field,value:item.value,version:item.reading.version},failure:null,proof:item.proof}));
  for (const item of failed) sequence.push({time:item.time,ordinal:item.ordinal,sample:null,failure:item.reason,proof:item.proof});
  sequence.sort((a,b)=>a.time-b.time || a.ordinal-b.ordinal);
  return {serial,start,end,accepted:successful.length,rejected:failed.length,details:sequence.slice(0,maximum),
    omitted:Math.max(0,sequence.length-maximum),registry:operation(registry,serial,start,end)};
}

type Outage={field:number;start:number;end:number;expected:number;actual:number;proof:Origin[]};
export function lookForGaps(input:Survey, channel:number, start:number,end:number,span:number,minimum:number) {
  interval(start,end);
  whole(span,1,end-start,"scan interval span");
  whole(minimum,1,200,"scan minimum");
  whole(channel,1,16,"scan channel");
  const registry=new Registry(input);
  const accepted=interpret(input,registry,start,end).accepted.filter(row=>row.channel===channel);
  const fields=new Set(accepted.map(row=>row.field));
  for (const {data} of registry.declarations()) {
    if (data.channel!==channel || data.starts>=end || data.ends<=start) continue;
    const check=operation(registry,data.serial,start,end);
    if (!check.found) continue;
    for (const row of check.intervals) if (row.decision.known) fields.add(row.decision.field);
  }
  if (Math.ceil((end-start)/span)*fields.size>12000) throw new RangeError("outage review exceeds the inspection allowance");
  const samples=new Map<string,typeof accepted>();
  for (const row of accepted) {
    const index=Math.floor((row.reading.time-start)/span);
    const k=row.field+":"+index;
    const batch=samples.get(k)??[];
    batch.push(row);
    samples.set(k,batch);
  }
  const missing:Outage[]=[];
  for (const field of [...fields].sort((a,b)=>a-b)) {
    for (let from=start, i=0;from<end;from+=span,i++) {
      const rows=samples.get(field+":"+i)??[];
      if (rows.length>=minimum) continue;
      missing.push({field,start:from,end:Math.min(end,from+span),expected:minimum,actual:rows.length,
        proof:distinct(rows.flatMap(item=>item.proof))});
    }
  }
  return {fields:fields.size,channel,start,end,span,totalSamples:accepted.length,missing};
}
