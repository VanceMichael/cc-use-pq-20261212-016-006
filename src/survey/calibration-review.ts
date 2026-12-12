import { whole, type Calibration } from "../fields/measurements.js";
import { distinct, Registry } from "./registry.js";
import { interval, interpret } from "./readings.js";
import type { Origin, Survey } from "../archive/intake.js";

type Conflict={version:number;at:number;kind:string;origins:Origin[]};
type Revision={version:number;effective:number;value:number;raw:number;observed:Origin[]};

export function history(registry:Registry,serial:number,from:number,to:number) {
  interval(from,to);
  whole(serial,1,65535,"device identity");
  const facts=registry.chronology(serial);
  if (!facts.found) return {known:false as const,origins:facts.proof};
  const conflicts:Conflict[]=[];
  const stable=[];
  for (const [version,choices] of facts.calibrations) {
    const observed=choices.filter(row=>row.data.starts<to);
    if (observed.length>1) {
      const possible=observed.slice().sort((a,b)=>a.data.starts-b.data.starts);
      conflicts.push({version,at:Math.max(from,possible[1].data.starts),kind:"calibration has competing records",
        origins:distinct(possible.flatMap(row=>row.sources))});
    }
    const before=observed.filter(row=>row.data.starts<=from);
    for (const row of observed) {
      const {data,sources}=row;
      const starts=Math.max(data.starts,from);
      if (before.length>1 && starts===from) continue;
      const actual=registry.calibration(serial,version,starts);
      if (actual.known) stable.push({version,starts,declared:data.starts,minimum:data.low,maximum:data.high,gain:data.gain,
        zero:data.zero,origins:sources});
    }
  }
  return {known:true as const,serial,stable,conflicts};
}

function value(input:Calibration,raw:number) {
  return (raw-input.zero)*input.gain;
}

export function difference(registry:Registry,serial:number,previous:number,next:number,at:number,raw:number) {
  whole(raw,-32768,32767,"raw reading");
  const a=registry.calibration(serial,previous,at), b=registry.calibration(serial,next,at);
  const origins=distinct([...a.sources,...b.sources]);
  const copies:Revision[]=[];
  const denied=[];
  for (const [id,found] of [[previous,a],[next,b]] as const) {
    if (!found.known) denied.push({version:id,reason:found.reason});
    else if (raw<found.data.low || raw>found.data.high) denied.push({version:id,reason:"raw reading not covered"});
    else copies.push({version:id,effective:found.data.starts,value:value(found.data,raw),raw,observed:found.sources});
  }
  return {serial,at,raw,copies,denied,delta:copies.length===2 ? copies[1].value-copies[0].value : null,origins};
}

export function materiality(survey:Survey, field:number, channel:number, from:number,to:number, low:number,high:number) {
  interval(from,to);
  whole(field,1,4096,"field");
  whole(channel,1,16,"channel");
  whole(low,-(2**30),2**30,"lower warning");
  whole(high,low+1,2**30,"upper warning");
  const registry=new Registry(survey);
  const result=interpret(survey,registry,from,to);
  const matching=result.accepted.filter(row=>row.field===field && row.channel===channel);
  const notices=matching.filter(row=>row.value<low || row.value>high).map(item=>({
    time:item.reading.time,serial:item.reading.serial,ordinal:item.reading.ordinal,
    reason:item.value<low ? "below warning threshold" : "above warning threshold",
    value:item.value,proof:item.proof,
  }));
  const notMeasured=result.rejected.flatMap(item=>{
    const where=registry.membership(item.serial,item.time);
    return where.known && where.field===field && where.channel===channel ? [item] : [];
  });
  return {field,channel,from,to,accepted:matching.length,verifiedNotices:notices,notMeasured};
}
