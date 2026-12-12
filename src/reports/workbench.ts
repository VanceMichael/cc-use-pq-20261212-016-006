import type { Origin, Survey } from "../archive/intake.js";
import { MAX_TIME, whole } from "../fields/measurements.js";
import { interval, interpret } from "../survey/readings.js";
import { Registry, distinct } from "../survey/registry.js";
import { coverage, request } from "../survey/coverage.js";

type Task = { source:string; page:number|null; action:string; bytes:number };
export function tasks(survey:Survey, maximum:number) {
  whole(maximum,1,250,"recovery worklist length");
  const work:Task[]=[];
  for (const file of survey.reports) {
    for (const issue of file.issues) {
      const action=file.parcel===null ? "verify source identity"
        : issue.reason.includes("boundary") || issue.reason.includes("lead") ? "ask for a complete journal"
        : "ask for a verified copy of the page";
      work.push({source:file.source,page:issue.page,action,bytes:issue.end-issue.offset});
    }
  }
  const compare=(item:Task)=>item.action==="verify source identity" ? 0 : item.action==="ask for a complete journal" ? 1 : 2;
  work.sort((a,b)=>compare(a)-compare(b) || a.source.localeCompare(b.source,"en") || (a.page??0)-(b.page??0));
  return {total:work.length,shown:work.slice(0,maximum),omitted:Math.max(0,work.length-maximum)};
}

export function chronology(survey:Survey, start:number, end:number, limit:number) {
  interval(start,end);
  whole(limit,1,400,"device change report length");
  const moves=[];
  const revisions=[];
  const registry=new Registry(survey);
  for (const {data} of registry.declarations()) {
    if (data.starts>=end || data.ends<=start) continue;
    const history=registry.chronology(data.serial);
    if (!history.found) continue;
    for (const instant of history.moves) {
      const t=instant[0].data.time;
      if (t<start || t>=end) continue;
      const current=registry.membership(data.serial,t);
      const previous=t>0 ? registry.membership(data.serial,t-1) : null;
      moves.push({device:data.serial,at:t,before:previous?.known ? previous.field : null,
        after:current.known ? current.field : null,problem:current.known ? null : current.reason,
        proof:distinct([...current.sources,...(previous?.sources??[])])});
    }
    for (const [version,choices] of history.calibrations) {
      for (const item of choices) {
        const t=item.data.starts;
        if (t<start || t>=end) continue;
        const latest=registry.calibration(data.serial,version,t);
        revisions.push({device:data.serial,at:t,revision:version,available:latest.known,proof:latest.sources});
      }
    }
  }
  const sort=(a:{at:number;device:number},b:{at:number;device:number})=>a.at-b.at || a.device-b.device;
  return {start,end,moves:moves.sort(sort).slice(0,limit),revisions:revisions.sort(sort).slice(0,limit),
    hiddenMoves:Math.max(0,moves.length-limit),hiddenRevisions:Math.max(0,revisions.length-limit)};
}

export function incidents(survey:Survey,start:number,end:number,limit:number) {
  whole(limit,1,300,"distinct incident categories");
  const registry=new Registry(survey);
  const findings=interpret(survey,registry,start,end);
  const counts=new Map<string,{first:number;last:number;devices:Set<number>;proof:Origin[];cases:number}>();
  for (const item of findings.rejected) {
    const entry=counts.get(item.reason)??{first:item.time,last:item.time,devices:new Set<number>(),proof:[],cases:0};
    entry.first=Math.min(entry.first,item.time);
    entry.last=Math.max(entry.last,item.time);
    entry.devices.add(item.serial);
    entry.cases++;
    for (const place of item.proof) entry.proof.push(place);
    counts.set(item.reason,entry);
  }
  const results=[...counts].sort(([,a],[,b])=>b.cases-a.cases).map(([reason,item])=>({
    ...item,reason,devices:[...item.devices].sort((a,b)=>a-b),proof:distinct(item.proof),
  }));
  return {start,end,accepted:findings.accepted.length,rejected:findings.rejected.length,
    sample:results.slice(0,limit),omitted:Math.max(0,results.length-limit)};
}

export function auditSpan(survey:Survey, plan:Parameters<typeof request>[0],maximum:number) {
  whole(maximum,1,100,"displayed findings");
  const outcome=coverage(survey,plan);
  const missing=outcome.periods.filter(x=>x.status==="missing");
  const newest=Math.max(-1,...outcome.periods.filter(x=>x.status==="complete").map(row=>row.end));
  return {field:plan.field,channel:plan.channel,from:plan.from,to:plan.to,
    lastCompleteBefore:newest<0 ? null : newest,
    products:outcome.periods.length,complete:outcome.complete,missing:missing.slice(0,maximum).map(row=>({
      time:row.start,end:row.end,observed:row.accepted,stillNeeded:Math.max(0,plan.require-row.accepted),
      held:row.rejected,material:row.proof,
    })),noneShown:Math.max(0,missing.length-maximum),
  };
}

export function chooseTime(raw:string) {
  if (!/^[0-9]+$/.test(raw)) throw new RangeError("inspection time must be a whole number");
  return whole(Number(raw),0,MAX_TIME,"inspection time");
}
