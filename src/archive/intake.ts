import { open } from "node:fs/promises";
import { BATCH_LIMIT, FILE_LIMIT, digest, scan, type Item, type Position } from "./journal.js";

const MAX_FILES=24;
const MAX_RECORDS=40000;
export type Origin=Position & {source:string;parcel:number;page:number};
export type Arrived={ source:string; bytes:Buffer };
export type Observation=Item & { origin:Origin };
export type Survey=ReturnType<typeof collect>;
type Address={source:string;path:string};

function label(raw: unknown) {
  if (typeof raw!=="string" || !/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(raw)) throw new RangeError("invalid survey source name");
  return raw;
}

function sources<T extends {source:string}>(items:readonly T[]) {
  if (!items.length || items.length>MAX_FILES) throw new RangeError("file count outside limits");
  const sorted=items.map(row=>({...row,source:label(row.source)})).sort((a,b)=>a.source.localeCompare(b.source,"en"));
  if (new Set(sorted.map(row=>row.source)).size!==sorted.length) throw new RangeError("duplicate survey source");
  return sorted;
}

export function collect(items:readonly Arrived[]) {
  const records:Observation[]=[];
  const reports=[];
  let bytes=0;
  for (const item of sources(items)) {
    bytes+=item.bytes.length;
    if (bytes>BATCH_LIMIT) throw new RangeError("survey batch exceeds byte limits");
    const result=scan(item.bytes);
    if (records.length+result.entries.length>MAX_RECORDS) throw new RangeError("survey batch exceeds record limits");
    const {entries,...head}=result;
    reports.push({...head,source:item.source,digest:digest(item.bytes)});
    for (const row of entries) {
      records.push({...row,origin:{source:item.source,parcel:result.parcel!,page:row.page,...row.evidence}});
    }
  }
  return {records,reports,bytes};
}

export async function read(name:string, max:number, range?:{begin:number;end:number}) {
  const file=await open(name,"r");
  try {
    const initial=await file.stat();
    if (!initial.isFile() || initial.size>max) throw new RangeError("source file exceeds its allowed size");
    const {begin,end}=range??{begin:0,end:initial.size};
    if (!Number.isSafeInteger(begin) || !Number.isSafeInteger(end) || begin<0 || end<begin || end>initial.size) {
      throw new RangeError("requested proof range missing");
    }
    const output=Buffer.alloc(end-begin);
    let at=0;
    while (at<output.length) {
      const part=await file.read(output,at,output.length-at,at+begin);
      if (!part.bytesRead) throw new Error("source file was shortened during intake");
      at+=part.bytesRead;
    }
    const after=await file.stat();
    if (initial.size!==after.size || initial.ctimeMs!==after.ctimeMs || initial.mtimeMs!==after.mtimeMs) {
      throw new Error("source file changed during intake");
    }
    return output;
  } finally {
    await file.close();
  }
}

export async function manifest(name:string):Promise<Address[]> {
  const raw:unknown = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await read(name,32768)));
  if (!Array.isArray(raw)) throw new RangeError("survey manifest must list source files");
  return sources(raw.map(row=>{
    if (!row || typeof row!=="object" || Object.keys(row).length!==2 || typeof row.path!=="string" || !row.path || row.path.includes("\0")) {
      throw new RangeError("invalid manifest path");
    }
    return {source:label(row.source),path:row.path};
  }));
}

export async function openSurvey(items:readonly Address[]) {
  const saved=new Map<string,string>();
  const result:Arrived[]=[];
  let spare=BATCH_LIMIT;
  for (const row of sources(items)) {
    const bytes=await read(row.path,Math.min(spare,FILE_LIMIT));
    spare-=bytes.length;
    result.push({source:row.source,bytes});
    saved.set(row.source,row.path);
  }
  return {survey:collect(result), input:result, locate:async (want:Origin)=>{
    const filename=saved.get(want.source);
    if (!filename) return null;
    try {
      const evidence=await read(filename,FILE_LIMIT,want);
      return digest(evidence)===want.digest ? evidence : null;
    } catch(error) {
      if (error instanceof RangeError) return null;
      throw error;
    }
  }};
}
