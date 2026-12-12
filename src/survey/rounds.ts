import type { Origin, Survey } from "../archive/intake.js";
import { whole } from "../fields/measurements.js";
import { distinct, Registry } from "./registry.js";
import { interpret,interval } from "./readings.js";
import { coverage,request } from "./coverage.js";

type Criteria=Parameters<typeof request>[0];
type Region={field:number;channel:number};
type Metric={readings:number;min:number;max:number;total:number;proof:Origin[]};
const MAX_REGIONS=48;

function compare(a:Region,b:Region) { return a.field-b.field || a.channel-b.channel; }

export function stations(data:Survey,from:number,to:number,minimum:number) {
  interval(from,to);
  whole(minimum,1,500,"survey minimum");
  const state=interpret(data,new Registry(data),from,to);
  const found=new Map<string,Metric & Region>();
  for (const row of state.accepted) {
    const k=row.field+":"+row.channel;
    const info=found.get(k)??{field:row.field,channel:row.channel,readings:0,min:row.value,max:row.value,total:0,proof:[]};
    info.readings++;
    info.min=Math.min(info.min,row.value);
    info.max=Math.max(info.max,row.value);
    info.total+=row.value;
    for (const source of row.proof) info.proof.push(source);
    found.set(k,info);
  }
  const regions=[...found.values()].sort(compare).map(row=>({...row,proof:distinct(row.proof),complete:row.readings>=minimum}));
  return {from,to,minimum,regions,rejected:state.rejected.length};
}

export function readiness(data:Survey, raw:Criteria[]) {
  whole(raw.length,1,MAX_REGIONS,"number of survey intervals");
  const outputs=[];
  const seen=new Set<string>();
  for (const query of raw) {
    const valid=request(query);
    const key=[valid.field,valid.channel,valid.from,valid.to,valid.step,valid.require].join(":");
    if (seen.has(key)) throw new RangeError("duplicate survey criteria");
    seen.add(key);
    const report=coverage(data,valid);
    const missed=report.periods.filter(row=>row.status==="missing");
    outputs.push({query,ready:report.complete,readings:report.periods.reduce((sum,item)=>sum+item.accepted,0),
      windows:report.periods.length,missing:missed.map(row=>({start:row.start,end:row.end,actual:row.accepted})),
      evidence:distinct(report.periods.flatMap(row=>row.proof))});
  }
  return {ready:outputs.filter(item=>item.ready).length,held:outputs.filter(item=>!item.ready).length,outputs};
}

export function overlap(data:Survey,a:Criteria,b:Criteria) {
  const first=coverage(data,a);
  const next=coverage(data,b);
  const key=(o:Origin)=>o.source+":"+o.begin+":"+o.digest;
  const left=distinct(first.periods.flatMap(row=>row.proof)), right=distinct(next.periods.flatMap(row=>row.proof));
  const keys=new Set(left.map(key));
  const common=right.filter(row=>keys.has(key(row)));
  return { firstReady:first.complete,secondReady:next.complete,common,firstOnly:left.length-common.length,secondOnly:right.length-common.length,
    totalBytes:distinct([...left,...right]).reduce((sum,item)=>sum+item.end-item.begin,0) };
}

export function timeline(input:Survey,regions:Region[],start:number,end:number,grain:number) {
  interval(start,end);
  whole(grain,1,end-start,"timeline grain");
  whole(regions.length,1,MAX_REGIONS,"number of survey regions");
  const seen=new Set<string>();
  const rows=[];
  for (const region of [...regions].sort(compare)) {
    const k=region.field+":"+region.channel;
    if (seen.has(k)) throw new RangeError("duplicate timeline region");
    seen.add(k);
    const grouped=coverage(input,{...region,from:start,to:end,step:grain,require:1});
    const values=grouped.periods.map(item=>({time:item.start,through:item.end,actual:item.accepted,
      rejected:item.rejected,average:item.accepted ? item.total/item.accepted : null,proof:item.proof}));
    rows.push({region,values});
  }
  return {start,end,grain,rows};
}
