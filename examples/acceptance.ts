import assert from "node:assert/strict";
import { mkdtemp,rm,writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execute } from "../src/main.js";
import { archive,north,south } from "./trials.js";

const box=await mkdtemp(join(tmpdir(),"field-acceptance-"));
try {
  const index=join(box,"manifest.json");
  const shot=join(box,"season.json");
  const order=join(box,"orders.json");
  const delivery=join(box,"delivery.json");
  const sources=[];
  const collected=archive();
  for (const item of collected) {
    const path=join(box,item.source);
    await writeFile(path,item.bytes);
    sources.push({path,source:item.source});
  }
  await writeFile(index,JSON.stringify(sources));
  const product=await execute(["seal",index,"12","2","130","150","10","1","4000",shot]);
  assert.ok(product && "sealed" in product && product.sealed);
  assert.deepEqual(product.report.periods.map(row=>row.total),[60,62]);
  await writeFile(order,JSON.stringify([{device:"north",...north},{device:"south",...south}]));
  const packageResult=await execute(["kit",index,order,"4000",delivery]);
  assert.ok(packageResult && "assigned" in packageResult && packageResult.assigned.length===2);
  await writeFile(sources[1].path,collected[1].bytes.subarray(0,-3));
  const intake=await execute(["intake",index]);
  assert.ok(Array.isArray(intake) && "problems" in intake[1] && intake[1].problems[0].page===5);
  const still=await execute(["coverage",index,"11","2","100","130","10","2"]);
  assert.ok(still && "complete" in still && still.complete);
  const lostArchive=await execute(["replay",index,shot]);
  assert.ok(lostArchive && "ok" in lostArchive && !lostArchive.ok);
  const device=await execute(["unpack-kit",delivery,"south"]);
  assert.ok(device && "report" in device && "ready" in device && device.ready);
  assert.deepEqual(device.report.periods.map(row=>row.total),[60,62]);
  console.log(JSON.stringify({sealed:product.sealed,northAvailable:still.complete,truncatedPage:intake[1].problems[0].page,
    originalReplay:lostArchive.ok,offlineKit:device.ready,southTotals:device.report.periods.map(row=>row.total)}));
} finally {
  await rm(box,{recursive:true,force:true});
}
