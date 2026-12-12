import { MAX_TIME, whole, type Calibration, type Device, type Handoff } from "../fields/measurements.js";
import type { Observation, Origin, Survey } from "../archive/intake.js";

export type Verified<T> = { data:T; sources:Origin[] };

export function distinct(items:Iterable<Origin>) {
  const ranges=new Map<string,Origin>();
  for (const row of items) ranges.set([row.source,row.parcel,row.page,row.begin,row.end,row.digest].join(":"),row);
  return [...ranges.values()].sort((a,b)=>a.source.localeCompare(b.source,"en") || a.begin-b.begin || a.end-b.end);
}

type Move = Verified<Handoff>[];
type DeviceState = { declaration:Verified<Device>; moves:Move[]; calibrations:Map<number,Verified<Calibration>[]> };

function combine<T>(things:Verified<T>[]) {
  const choices=new Map<string,Verified<T>>();
  for (const item of things) {
    const k=JSON.stringify(item.data);
    const previous=choices.get(k)??{data:item.data,sources:[]};
    previous.sources.push(...item.sources);
    choices.set(k,previous);
  }
  return [...choices.values()].map(row=>({...row,sources:distinct(row.sources)}));
}

export class Registry {
  private readonly bySerial=new Map<number,DeviceState>();
  readonly conflictingDevices=new Map<number,Origin[]>();

  constructor(survey:Survey) {
    const devices=new Map<number,Verified<Device>[]>();
    const moves=new Map<number,Map<number,Move>>();
    const adjustments=new Map<number,Map<number,Verified<Calibration>[]>>();

    for (const {row,origin} of survey.records) {
      if (row.kind==="device") {
        const pending=devices.get(row.serial)??[];
        pending.push({data:row,sources:[origin]});
        devices.set(row.serial,pending);
      }
      if (row.kind==="calibration") {
        const revisions=adjustments.get(row.serial)??new Map();
        const pending=revisions.get(row.version)??[];
        pending.push({data:row,sources:[origin]});
        revisions.set(row.version,pending);
        adjustments.set(row.serial,revisions);
      }
      if (row.kind==="handoff") {
        const times=moves.get(row.serial)??new Map();
        const pending=times.get(row.time)??[];
        pending.push({data:row,sources:[origin]});
        times.set(row.time,pending);
        moves.set(row.serial,times);
      }
    }
    for (const [serial,copies] of devices) {
      const forms=combine(copies);
      if (forms.length!==1) {
        this.conflictingDevices.set(serial,distinct(forms.flatMap(row=>row.sources)));
        continue;
      }
      const chronology=[...(moves.get(serial)??[])].sort(([a],[b])=>a-b).map(([,rows])=>combine(rows));
      const calibrated=new Map([...(adjustments.get(serial)??[])].map(([rev,rows])=>[rev,combine(rows)]));
      this.bySerial.set(serial,{declaration:forms[0],moves:chronology,calibrations:calibrated});
    }
  }

  membership(serial:number, t:number) {
    whole(t,0,MAX_TIME,"membership time");
    const registered=this.bySerial.get(serial);
    if (!registered) return { known:false as const,
      reason:this.conflictingDevices.has(serial) ? "conflicting device declarations" : "device not registered",
      sources:this.conflictingDevices.get(serial)??[] };
    const {declaration,moves}=registered;
    const proof=[...declaration.sources];
    if (t<declaration.data.starts || t>=declaration.data.ends) return {known:false as const,reason:"device outside its registered period",sources:proof};
    let field=declaration.data.field;
    for (const row of moves) {
      if (row[0].data.time>t) break;
      if (row[0].data.time<declaration.data.starts) continue;
      proof.push(...row.flatMap(item=>item.sources));
      if (row.length!==1 || row[0].data.oldField!==field) {
        return {known:false as const,reason:"field transfer cannot be independently verified",sources:distinct(proof)};
      }
      field=row[0].data.newField;
    }
    return {known:true as const,field,channel:declaration.data.channel,sources:distinct(proof)};
  }

  calibration(serial:number, version:number, t:number) {
    whole(t,0,MAX_TIME,"observation time");
    const base=this.bySerial.get(serial);
    const versions=(base?.calibrations.get(version)??[]).filter(row=>row.data.starts<=t);
    if (versions.length!==1) return {known:false as const,reason:versions.length ? "calibration edition is ambiguous" : "calibration edition is not effective yet",
      sources:distinct(versions.flatMap(row=>row.sources))};
    return {known:true as const,...versions[0]};
  }

  declarations() {
    return [...this.bySerial.values()].map(row=>row.declaration).sort((a,b)=>a.data.serial-b.data.serial);
  }

  chronology(serial:number) {
    const base=this.bySerial.get(serial);
    if (!base) return {found:false as const,proof:this.conflictingDevices.get(serial)??[]};
    return {found:true as const,start:base.declaration,moves:base.moves,calibrations:[...base.calibrations].sort(([a],[b])=>a-b)};
  }
}

export function recordOrigin(row:Observation) {
  return {source:row.origin.source,parcel:row.origin.parcel,page:row.origin.page,
    begin:row.origin.begin,end:row.origin.end,digest:row.origin.digest};
}
