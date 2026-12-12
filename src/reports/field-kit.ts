import { digest, restoreRow } from "../archive/journal.js";
import type { Observation, Origin, Survey } from "../archive/intake.js";
import { whole } from "../fields/measurements.js";
import { request } from "../survey/coverage.js";
import { distinct } from "../survey/registry.js";
import { cost, parse, seal, shape } from "./receipt.js";

const PACKAGE_BYTES=2*1024*1024;
const DEVICE_LIMIT=36;
type Query=Parameters<typeof request>[0];
type Reader=(item:Origin)=>Promise<Buffer|null>;
type Receipt=ReturnType<typeof parse>;
type Material={origin:Origin;bytes:string};
type Issue={device:string;reason:string;required:number|null};

function name(raw:unknown) {
  if (typeof raw!=="string" || !/^[A-Za-z0-9_-]{1,40}$/.test(raw)) throw new RangeError("invalid recipient identity");
  return raw;
}

export function orders(raw:unknown) {
  if (!Array.isArray(raw) || !raw.length || raw.length>DEVICE_LIMIT) throw new RangeError("recipient count outside allowance");
  const seen=new Set<string>();
  return raw.map(row=>{
    const item=shape(row,["device","field","channel","from","to","step","require"]);
    const {device,...rest}=item;
    const destination=name(device);
    if (seen.has(destination)) throw new RangeError("duplicate recipient");
    seen.add(destination);
    return {device:destination,query:request(rest as Query)};
  });
}

function key(item:Origin) {
  return [item.source,item.parcel,item.page,item.begin,item.end,item.digest].join(":");
}

export async function packageKits(survey:Survey, raw:unknown, limit:number, locate:Reader) {
  whole(limit,1,PACKAGE_BYTES,"equipment proof budget");
  const rows=orders(raw);
  const payload=new Map<string,Material>();
  const kits:{device:string;receipt:Receipt;material:string[]}[]=[];
  const pending:Issue[]=[];
  let sent=0;
  for (const {device,query} of rows) {
    const winner=seal(survey,query);
    if (!winner.sealed) {
      pending.push({device,reason:winner.reason,required:winner.bytes??null});
      continue;
    }
    const missing=winner.receipt.origins.filter(row=>!payload.has(key(row)));
    const needed=cost(missing);
    if (sent+needed>limit) {
      pending.push({device,reason:"complete kit outside remaining byte allowance",required:needed});
      continue;
    }
    const candidates:Material[]=[];
    for (const item of missing) {
      const data=await locate(item);
      if (!data || data.length!==item.end-item.begin || digest(data)!==item.digest) break;
      candidates.push({origin:item,bytes:data.toString("base64")});
    }
    if (missing.length!==candidates.length) {
      pending.push({device,reason:"one or more original readings can no longer be verified",required:null});
      continue;
    }
    for (const row of candidates) payload.set(key(row.origin),row);
    kits.push({device,receipt:winner.receipt,material:winner.receipt.origins.map(key)});
    sent+=needed;
  }
  const included={limit,sent,kits,pending,proof:[...payload.values()]};
  return {...included,stamp:digest(Buffer.from(JSON.stringify(included)))};
}

export function unpackKit(raw:unknown, requested:string) {
  name(requested);
  const record=shape(raw,["limit","sent","kits","pending","proof","stamp"]);
  const {limit,sent,kits,pending,proof,stamp}=record;
  whole(limit as number,1,PACKAGE_BYTES,"equipment proof budget");
  whole(sent as number,0,limit as number,"accounted proof bytes");
  if (!Array.isArray(kits) || !Array.isArray(pending) || kits.length+pending.length>DEVICE_LIMIT
      || !Array.isArray(proof) || proof.length>60000) throw new RangeError("invalid equipment kit contents");
  const check=digest(Buffer.from(JSON.stringify({limit,sent,kits,pending,proof})));
  if (check!==stamp) throw new RangeError("equipment kit checksum mismatch");
  const shared=new Map<string,Buffer>();
  const known=new Map<string,Origin>();
  const devices=new Set<string>();
  const receipts=new Map<string,Receipt>();
  for (const item of kits) {
    const entry=shape(item,["device","receipt","material"]);
    const device=name(entry.device);
    if (devices.has(device)) throw new RangeError("recipient repeated");
    devices.add(device);
    const receipt=parse(entry.receipt);
    const needs=receipt.origins.map(key);
    if (JSON.stringify(needs)!==JSON.stringify(entry.material)) throw new RangeError("device proof set differs from its receipt");
    receipts.set(device,receipt);
    for (const row of receipt.origins) known.set(key(row),row);
  }
  let bytes=0;
  for (const item of proof) {
    const {origin,bytes:rawData}=shape(item,["origin","bytes"]);
    if (!origin || typeof origin!=="object") throw new RangeError("invalid source material range");
    const target=key(origin as Origin);
    const exact=known.get(target);
    if (!exact || JSON.stringify(exact)!==JSON.stringify(origin) || shared.has(target) || typeof rawData!=="string"
        || rawData.length!==Math.ceil((exact.end-exact.begin)/3)*4) throw new RangeError("invalid or unused source material");
    const data=Buffer.from(rawData,"base64");
    if (data.length!==exact.end-exact.begin || data.toString("base64")!==rawData || digest(data)!==exact.digest) {
      throw new RangeError("proof does not match source digest");
    }
    bytes+=data.length;
    if (bytes>(limit as number)) throw new RangeError("source data exceeds transfer allowance");
    shared.set(target,data);
  }
  if (shared.size!==known.size || bytes!==sent) throw new RangeError("equipment kit byte total differs");
  for (const issue of pending) {
    const {device:rawName,reason,required}=shape(issue,["device","reason","required"]);
    const device=name(rawName);
    if (devices.has(device) || typeof reason!=="string" || !reason || reason.length>160) throw new RangeError("invalid held recipient");
    if (required!==null) whole(required as number,1,PACKAGE_BYTES,"requested proof amount");
    devices.add(device);
  }
  const delivered=receipts.get(requested);
  if (!delivered) return {ready:false as const,reason:"recipient has no verified kit"};
  const records:Observation[]=[];
  for (const [index, origin] of delivered.origins.entries()) {
    const material=shared.get(key(origin));
    if (!material) throw new RangeError("source range missing from kit");
    const row=restoreRow(material);
    records.push({row,page:origin.page,index,origin,evidence:{begin:origin.begin,end:origin.end,digest:origin.digest}});
  }
  const physical=cost(distinct(delivered.origins));
  const snapshot:Survey={records,reports:[],bytes:physical};
  const reconstructed=seal(snapshot,delivered.request);
  if (!reconstructed.sealed || reconstructed.receipt.stamp!==delivered.stamp) {
    return {ready:false as const,reason:"verified rows cannot independently reproduce the survey conclusion"};
  }
  return {ready:true as const,receipt:delivered,verifiedBytes:physical,report:reconstructed.report};
}
