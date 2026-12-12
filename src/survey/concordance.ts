import type { Origin, Survey } from "../archive/intake.js";
import { whole } from "../fields/measurements.js";
import { interval, interpret } from "./readings.js";
import { Registry, distinct } from "./registry.js";

type Pair = { first: number; second: number; valueFirst:number; valueSecond:number; at:number; evidence:Origin[] };

export function compareSensors(survey:Survey, field:number, channel:number, a:number,b:number, from:number,to:number, allowance:number) {
  interval(from,to);
  whole(field,1,4096,"comparison field");
  whole(channel,1,16,"measurement channel");
  whole(a,1,65535,"first device");
  whole(b,1,65535,"second device");
  whole(allowance,0,2**30,"reading tolerance");
  if (a===b) throw new RangeError("two different devices are required");
  const evaluated=interpret(survey,new Registry(survey),from,to);
  const filters=evaluated.accepted.filter(row=>row.field===field && row.channel===channel
    && (row.reading.serial===a || row.reading.serial===b));
  const pairs=new Map<string,typeof filters>();
  for (const item of filters) {
    const k=item.reading.time+":"+item.reading.ordinal;
    const found=pairs.get(k)??[];
    found.push(item);
    pairs.set(k,found);
  }
  const different:Pair[]=[];
  const unpaired=[];
  let equal=0;
  for (const [,rows] of pairs) {
    const x=rows.find(row=>row.reading.serial===a), y=rows.find(row=>row.reading.serial===b);
    if (!x || !y) {
      unpaired.push({at:rows[0].reading.time,ordinal:rows[0].reading.ordinal,serial:rows[0].reading.serial,proof:rows[0].proof});
      continue;
    }
    if (Math.abs(x.value-y.value)<=allowance) equal++;
    else different.push({first:a,second:b,valueFirst:x.value,valueSecond:y.value,at:x.reading.time,
      evidence:distinct([...x.proof,...y.proof])});
  }
  return {field,channel,allowance,equal,different,unpaired};
}

export function samplesByDevice(input:Survey, start:number,end:number,limit:number) {
  interval(start,end);
  whole(limit,1,200,"device count limit");
  const evaluated=interpret(input,new Registry(input),start,end);
  const results=new Map<number,{accepted:number;rejected:number;fields:Set<number>;sources:Origin[]}>();
  function detail(id:number) {
    const value=results.get(id)??{accepted:0,rejected:0,fields:new Set<number>(),sources:[]};
    results.set(id,value);
    return value;
  }
  for (const row of evaluated.accepted) {
    const item=detail(row.reading.serial);
    item.accepted++;
    item.fields.add(row.field);
    for (const origin of row.proof) item.sources.push(origin);
  }
  for (const row of evaluated.rejected) {
    const item=detail(row.serial);
    item.rejected++;
    for (const origin of row.proof) item.sources.push(origin);
  }
  const inventory=[...results].sort(([a],[b])=>a-b).slice(0,limit);
  const rows=inventory.map(([device,result])=>({device,...result,fields:[...result.fields].sort((a,b)=>a-b),sources:distinct(result.sources)}));
  return {start,end,rows,devices:results.size,omitted:Math.max(0,results.size-limit)};
}

export function comparePeriods(first:Survey, second:Survey, region:{field:number;channel:number}, start:number,end:number) {
  interval(start,end);
  whole(region.field,1,4096,"comparison field");
  whole(region.channel,1,16,"comparison channel");
  const state=(input:Survey)=>interpret(input,new Registry(input),start,end).accepted
    .filter(row=>row.field===region.field && row.channel===region.channel);
  const prior=state(first);
  const later=state(second);
  const identity=(row:typeof prior[number])=>[row.reading.serial,row.reading.time,row.reading.ordinal].join(":");
  const before=new Map(prior.map(row=>[identity(row),row]));
  const after=new Map(later.map(row=>[identity(row),row]));
  const missing=[];
  const altered=[];
  const newRows=[];
  for (const [key,row] of before) {
    const found=after.get(key);
    if (!found) missing.push({reading:row.reading,value:row.value,proof:row.proof});
    else if (found.value!==row.value || found.reading.version!==row.reading.version) {
      altered.push({reading:row.reading,before:row.value,after:found.value,version:found.reading.version,
        proof:distinct([...row.proof,...found.proof])});
    }
  }
  for (const [key,row] of after) if (!before.has(key)) newRows.push({reading:row.reading,value:row.value,proof:row.proof});
  return {region,start,end,missing,newRows,altered,unchanged:prior.length-missing.length-altered.length};
}

export function measuringRange(survey:Survey,field:number,channel:number,from:number,to:number,width:number) {
  whole(field,1,4096,"range field");
  whole(channel,1,16,"range channel");
  whole(width,1,2**30,"histogram cell width");
  const matching=interpret(survey,new Registry(survey),from,to).accepted.filter(row=>row.field===field && row.channel===channel);
  const bins=new Map<number,{count:number;proof:Origin[]}>();
  for (const row of matching) {
    const index=Math.floor(row.value/width);
    const bin=bins.get(index)??{count:0,proof:[]};
    bin.count++;
    for (const item of row.proof) bin.proof.push(item);
    bins.set(index,bin);
  }
  const cells=[...bins].sort(([a],[b])=>a-b).map(([index,bin])=>({lower:index*width,upper:(index+1)*width,
    count:bin.count,origins:distinct(bin.proof)}));
  return {field,channel,from,to,count:matching.length,cells};
}
