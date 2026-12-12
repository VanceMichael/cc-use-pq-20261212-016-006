import { scan, writeJournal, type Edition, type Page } from "./journal.js";
import type { Survey } from "./intake.js";
import { whole } from "../fields/measurements.js";

export function changeEdition(bytes:Buffer,target:Edition) {
  whole(target,1,2,"desired edition");
  const original=scan(bytes);
  if (original.parcel===null || original.issues.length || !original.acceptedPages.length) {
    return {converted:false as const,issues:original.issues};
  }
  const page=new Map<number,Page>(original.acceptedPages.map(sequence=>[sequence,{sequence,rows:[]}]));
  for (const {row,page:index} of original.entries) page.get(index)!.rows.push(row);
  const data=writeJournal(original.parcel,target,[...page.values()]);
  const check=scan(data);
  if (check.issues.length || JSON.stringify(check.entries.map(row=>row.row))!==JSON.stringify(original.entries.map(row=>row.row))) {
    throw new Error("reconstructed journal changed measurements");
  }
  return {converted:true as const,data,target,parcel:original.parcel,physical:bytes.length,convertedBytes:data.length,pages:page.size};
}

export function compareJournals(first:Buffer,second:Buffer) {
  const a=scan(first), b=scan(second);
  if (a.parcel===null || b.parcel===null || a.parcel!==b.parcel) {
    return {compared:false as const,reason:"journals do not identify the same parcel"};
  }
  const earlier=new Map(a.acceptedPages.map(page=>[page,a.entries.filter(row=>row.page===page)]));
  const later=new Map(b.acceptedPages.map(page=>[page,b.entries.filter(row=>row.page===page)]));
  const pages=[];
  for (const page of [...new Set([...earlier.keys(),...later.keys()])].sort((x,y)=>x-y)) {
    const old=earlier.get(page);
    const next=later.get(page);
    const identical=JSON.stringify(old?.map(row=>row.row))===JSON.stringify(next?.map(row=>row.row));
    pages.push({page,before:old?.length??0,after:next?.length??0,identical,
      evidenceBefore:old?.map(row=>row.evidence)??[],evidenceAfter:next?.map(row=>row.evidence)??[]});
  }
  return {compared:true as const,parcel:a.parcel,pages,physicalChange:b.bytes-a.bytes,earlier:a.issues,later:b.issues,
    equivalent:!a.issues.length && !b.issues.length && pages.every(row=>row.identical)};
}

export function parole(report:Survey, parcel:number) {
  whole(parcel,1,65535,"parcel identifier");
  const found=report.reports.filter(row=>row.parcel===parcel);
  const pages=new Map<number,Set<string>>();
  for (const file of found) {
    for (const page of file.acceptedPages) {
      const visited=pages.get(page)??new Set();
      visited.add(file.source);
      pages.set(page,visited);
    }
  }
  return {parcel,copies:found.length,physical:found.reduce((sum,item)=>sum+item.bytes,0),
    pages:[...pages].sort(([a],[b])=>a-b).map(([page,sources])=>({page,sources:[...sources]})),
    unreadable:found.flatMap(file=>file.issues.map(row=>({source:file.source,...row})))};
}
