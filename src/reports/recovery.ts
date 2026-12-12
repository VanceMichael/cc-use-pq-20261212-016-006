import { BATCH_LIMIT, digest, scan } from "../archive/journal.js";
import { collect, type Arrived, type Survey } from "../archive/intake.js";
import { whole } from "../fields/measurements.js";
import { contrast, request } from "../survey/coverage.js";
import { interpret } from "../survey/readings.js";
import { Registry } from "../survey/registry.js";

type Request = Parameters<typeof request>[0];

export function pages(survey:Survey) {
  return survey.reports.map(file=>({
    source:file.source,parcel:file.parcel,edition:file.edition,confirmed:file.acceptedPages,
    problems:file.issues.map(issue=>({...issue,bytes:issue.end-issue.offset})),
    physical:file.bytes,hash:file.digest,
  }));
}

export function affected(survey:Survey, source:string, from:number,to:number) {
  const original=interpret(survey,new Registry(survey),from,to);
  const others={...survey,records:survey.records.filter(item=>item.origin.source!==source)};
  const next=interpret(others,new Registry(others),from,to);
  const id=(row:{serial:number;time:number;ordinal:number})=>[row.serial,row.time,row.ordinal].join(":");
  const rows=new Map(next.accepted.map(row=>[id(row.reading),row]));
  const old=new Map(original.accepted.map(row=>[id(row.reading),row]));
  const blocked=new Map(next.rejected.map(row=>[id(row),row]));
  return {source,available:survey.reports.some(file=>file.source===source),before:old.size,after:rows.size,
    lost:[...old].filter(([key])=>!rows.has(key)).map(([key,row])=>({reading:row.reading,proof:row.proof,
      reason:blocked.get(key)?.reason??"reading is unavailable"})),
    restored:[...rows].filter(([key])=>!old.has(key)).map(([,row])=>({reading:row.reading,proof:row.proof})),
    changed:[...rows].filter(([key,row])=>{
      const previous=old.get(key);
      return previous && (previous.field!==row.field || previous.channel!==row.channel || previous.value!==row.value);
    }).map(([key,row])=>({reading:row.reading,from:old.get(key)!.field,field:row.field,value:row.value,proof:row.proof})),
  };
}

export function replacement(original:Arrived[], incoming:Arrived, capacity:number, checks:Request[]) {
  whole(capacity,1,BATCH_LIMIT,"replacement byte budget");
  whole(checks.length,1,20,"inspection comparisons");
  const found=original.find(row=>row.source===incoming.source);
  if (!found) return {accepted:false as const,reason:"replacement is not for a known source"};
  const past=scan(found.bytes);
  const candidate=scan(incoming.bytes);
  if (past.parcel===null || candidate.parcel!==past.parcel || candidate.issues.length) {
    return {accepted:false as const,reason:"new journal belongs to another parcel or has an unresolved page",issues:candidate.issues};
  }
  const next=original.map(item=>item===found ? incoming : item);
  const size=next.reduce((sum,item)=>sum+item.bytes.length,0);
  if (size>capacity) return {accepted:false as const,reason:"the set exceeds the replacement byte budget",size};
  const before=collect(original);
  const after=collect(next);
  const oldPages=new Map(past.acceptedPages.map(page=>[page,past.entries.filter(row=>row.page===page)]));
  const changed=[];
  for (const page of candidate.acceptedPages) {
    const entries=candidate.entries.filter(row=>row.page===page);
    const earlier=oldPages.get(page);
    if (!earlier || JSON.stringify(entries.map(x=>x.row))!==JSON.stringify(earlier.map(x=>x.row))) {
      changed.push({page,was:earlier?.length??0,now:entries.length});
    }
    oldPages.delete(page);
  }
  return {accepted:true as const,source:incoming.source,beforeDigest:digest(found.bytes),afterDigest:digest(incoming.bytes),
    removedPages:[...oldPages.keys()],changed,size,checks:checks.map(query=>contrast(before,after,query))};
}
