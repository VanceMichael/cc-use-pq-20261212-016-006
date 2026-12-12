import { link, open, unlink } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { digest, FILE_LIMIT } from "../archive/journal.js";
import type { Origin, Survey } from "../archive/intake.js";
import { whole } from "../fields/measurements.js";
import { coverage, request } from "../survey/coverage.js";
import { distinct } from "../survey/registry.js";

const SCHEMA = "FIELD-SURVEY-1";
const MATERIAL_LIMIT=2*1024*1024;
const JSON_LIMIT=4*1024*1024;
const PROOF_LIMIT=25000;
type Request=Parameters<typeof request>[0];
type Body={version:typeof SCHEMA;request:Request;verdict:string;origins:Origin[]};
type Seal=Body & {stamp:string};
type Find=(item:Origin)=>Promise<Buffer|null>;

function hash(value:unknown) {
  return digest(Buffer.from(JSON.stringify(value)));
}

export function cost(origins:Origin[]) {
  return origins.reduce((sum,item)=>sum+item.end-item.begin,0);
}

export function shape(row:unknown, names:string[]) {
  if (!row || typeof row!=="object" || Array.isArray(row) || Object.keys(row).length!==names.length
      || !names.every(name=>Object.hasOwn(row,name))) throw new RangeError("unrecognized receipt fields");
  return row as {[x:string]:unknown};
}

function parseOrigin(row:unknown): Origin {
  const entry=shape(row,["source","parcel","page","begin","end","digest"]);
  const {source,digest}=entry;
  if (typeof source!=="string" || !/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(source)
     || typeof digest!=="string" || !/^[a-f0-9]{64}$/.test(digest)) throw new RangeError("invalid physical proof identity");
  const parcel=whole(entry.parcel as number,1,65535,"parcel");
  const page=whole(entry.page as number,1,65535,"journal page");
  const begin=whole(entry.begin as number,22,FILE_LIMIT-1,"proof begin");
  const end=whole(entry.end as number,begin+1,Math.min(FILE_LIMIT,begin+21),"proof end");
  return {source,parcel,page,begin,end,digest};
}

export function seal(survey:Survey, raw:Request, limit=MATERIAL_LIMIT) {
  whole(limit,1,MATERIAL_LIMIT,"archive proof budget");
  const report=coverage(survey,raw);
  if (!report.complete) return {sealed:false as const,reason:"some inspection intervals remain unresolved",report};
  const origins=distinct(report.periods.flatMap(row=>row.proof));
  const bytes=cost(origins);
  if (origins.length>PROOF_LIMIT || bytes>limit) return {sealed:false as const,reason:"original proof exceeds allowance",report,bytes};
  const {field,channel,from,to,step,require}=report.request;
  const normalized={field,channel,from,to,step,require};
  const decision={request:normalized,complete:report.complete,periods:report.periods.map(({proof:_source,...line})=>line)};
  const body:Body={version:SCHEMA,request:normalized,verdict:hash(decision),origins};
  return {sealed:true as const,receipt:{...body,stamp:hash(body)},report,bytes};
}

export function parse(raw:unknown):Seal {
  const value=shape(raw,["version","request","verdict","origins","stamp"]);
  if (value.version!==SCHEMA || typeof value.verdict!=="string" || !/^[a-f0-9]{64}$/.test(value.verdict)) {
    throw new RangeError("invalid survey receipt version or digest");
  }
  if (!Array.isArray(value.origins) || !value.origins.length || value.origins.length>PROOF_LIMIT) {
    throw new RangeError("invalid proof count in receipt");
  }
  const origins=value.origins.map(parseOrigin);
  if (cost(origins)>MATERIAL_LIMIT || JSON.stringify(origins)!==JSON.stringify(distinct(origins))) {
    throw new RangeError("physical proof exceeds size or is not canonical");
  }
  const {field,channel,from,to,step,require}=shape(value.request,["field","channel","from","to","step","require"]) as Request;
  const query=request({field,channel,from,to,step,require});
  const body:Body={version:SCHEMA,request:query,verdict:value.verdict,origins};
  const stamp=hash(body);
  if (stamp!==value.stamp) throw new RangeError("inspection receipt changed");
  return {...body,stamp};
}

export async function replay(survey:Survey, raw:unknown, find:Find) {
  const receipt=parse(raw);
  const lost=[];
  for (const item of receipt.origins) {
    const proof=await find(item);
    if (!proof || proof.length!==item.end-item.begin || digest(proof)!==item.digest) lost.push(item);
  }
  if (lost.length) return {ok:false as const,reason:"the archived physical evidence does not exist",lost};
  const rebuilt=seal(survey,receipt.request);
  if (!rebuilt.sealed || rebuilt.receipt.stamp!==receipt.stamp) {
    return {ok:false as const,reason:"survey conditions do not match the archived decision",lost};
  }
  return {ok:true as const,report:rebuilt.report,bytes:cost(receipt.origins)};
}

export async function save(filename:string, receipt:Seal) {
  const bytes=Buffer.from(JSON.stringify(parse(receipt))+"\n");
  if (bytes.length>JSON_LIMIT) throw new RangeError("receipt file outside limits");
  const target=resolve(filename);
  const temp=resolve(dirname(target),".survey-"+randomUUID());
  const file=await open(temp,"wx",0o600);
  try {
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    await link(temp,target);
  } finally {
    await unlink(temp);
  }
}

export async function load(filename:string) {
  const file=await open(filename,"r");
  try {
    const info=await file.stat();
    if (!info.isFile() || info.size>JSON_LIMIT) throw new RangeError("receipt file outside limits");
    const bytes=Buffer.alloc(info.size+1);
    let offset=0;
    while (offset<bytes.length) {
      const read=await file.read(bytes,offset,bytes.length-offset,offset);
      if (!read.bytesRead) break;
      offset+=read.bytesRead;
    }
    if (offset!==info.size) throw new Error("receipt changed during read");
    return parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(0,offset))));
  } finally {
    await file.close();
  }
}
