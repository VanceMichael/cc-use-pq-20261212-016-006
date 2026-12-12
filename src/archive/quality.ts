import { FILE_LIMIT, scan, type Receipt } from "./journal.js";
import type { Survey } from "./intake.js";
import { whole } from "../fields/measurements.js";

export function validation(filename:string, bytes:Buffer) {
  const read=scan(bytes);
  const usable=read.acceptedPages.length;
  const payload=read.entries.reduce((sum,item)=>sum+item.evidence.end-item.evidence.begin,0);
  const invalid=read.issues.reduce((sum,item)=>sum+item.end-item.offset,0);
  return {name:filename,edition:read.edition,parcel:read.parcel,usable,payload,invalid,total:bytes.length,
    tag:read.parcel===null ? "unknown" : usable ? "readable" : "no verified pages",
    broken:read.issues};
}

function signature(report:Receipt) {
  return JSON.stringify(report.entries.map(entry=>[entry.page,entry.index,entry.row]));
}

export function archiveAlternatives(name:string, incoming:Buffer[]) {
  whole(incoming.length,1,24,"archive copies");
  const groups=new Map<number,{signature:string;count:number;order:number[]}[]>();
  const unreadable=[];
  for (const [i,bytes] of incoming.entries()) {
    const report=scan(bytes);
    if (report.parcel===null || report.issues.length) {
      unreadable.push({copy:i,recognized:report.parcel,issues:report.issues});
      continue;
    }
    const group=groups.get(report.parcel)??[];
    const mark=signature(report);
    const prior=group.find(row=>row.signature===mark);
    if (prior) {
      prior.count++;
      prior.order.push(i);
    } else group.push({signature:mark,count:1,order:[i]});
    groups.set(report.parcel,group);
  }
  return {name,count:incoming.length,unreadable,groups:[...groups].sort(([a],[b])=>a-b).map(([parcel,items])=>({
    parcel,versions:items.length,consistent:items.length===1,
    copies:items.map(row=>({count:row.count,inputs:row.order})),
  }))};
}

export function statistics(survey:Survey,limit:number) {
  whole(limit,1,100,"file summary limit");
  const totals={files:survey.reports.length,bytes:survey.bytes,rows:survey.records.length,
    fullyVerified:0,partial:0,unknown:0,verifiedPages:0};
  const reports=[];
  for (const item of survey.reports) {
    if (item.parcel===null) totals.unknown++;
    else if (item.issues.length) totals.partial++;
    else totals.fullyVerified++;
    totals.verifiedPages+=item.acceptedPages.length;
    const diagnostics={partialPage:0,badChecksum:0,other:0};
    for (const issue of item.issues) {
      if (issue.reason.includes("boundary") || issue.reason.includes("lead")) diagnostics.partialPage++;
      else if (issue.reason.includes("checksum")) diagnostics.badChecksum++;
      else diagnostics.other++;
    }
    if (reports.length<limit) reports.push({name:item.source,parcel:item.parcel,remainingBytes:FILE_LIMIT-item.bytes,diagnostics});
  }
  return {totals,reports,omitted:Math.max(0,totals.files-limit)};
}
