import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp,rm,writeFile,readFile,readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collect } from "../src/archive/intake.js";
import { digest,writeJournal } from "../src/archive/journal.js";
import { cost,load,parse,replay,save,seal } from "../src/reports/receipt.js";
import { orders,packageKits,unpackKit } from "../src/reports/field-kit.js";
import { affected,pages,replacement } from "../src/reports/recovery.js";
import { auditSpan,chronology,incidents,tasks } from "../src/reports/workbench.js";
import { execute } from "../src/main.js";
import { archive,first,moved,north,proof,reading,results,south } from "../examples/trials.js";

test("completed receipt verifies both its original materials and derived measurements",async()=>{
  const input=archive();
  const data=collect(input);
  const reported=seal(data,north);
  assert.ok(reported.sealed);
  assert.equal(reported.bytes,cost(reported.receipt.origins));
  assert.equal(reported.receipt.origins.filter(row=>row.source==="Samples").length,6);
  assert.deepEqual(parse(reported.receipt),reported.receipt);
  const replayed=await replay(data,reported.receipt,proof(input));
  assert.ok(replayed.ok);
  assert.deepEqual(replayed.report.periods.map(x=>x.total),[91,99,104]);
  const lost=await replay(data,reported.receipt,proof(input.slice(0,1)));
  assert.equal(lost.ok,false);
  if (!lost.ok) assert.equal(lost.lost.length,6);
});

test("replaying with a later conflicting raw observation may keep the original bytes but changes the outcome",async()=>{
  const input=archive();
  const previous=seal(collect(input),north);
  assert.ok(previous.sealed);
  const modified=archive([reading(71,115,56)]);
  const comparison=await replay(collect(modified),previous.receipt,proof(modified));
  assert.equal(comparison.ok,false);
  if (!comparison.ok) {
    assert.equal(comparison.lost.length,0);
    assert.match(comparison.reason,/archived decision/);
  }
  const limited=seal(collect(input),north,previous.bytes-1);
  assert.equal(limited.sealed,false);
  if (!limited.sealed) assert.match(limited.reason,/allowance/);
});

test("seal is stable across criteria ordering and refuses altered receipts",()=>{
  const first=seal(results(),north);
  const {from,to,field,channel,require,step}=north;
  const next=seal(results(),{require,step,channel,field,to,from});
  assert.ok(first.sealed && next.sealed);
  assert.equal(first.receipt.stamp,next.receipt.stamp);
  assert.throws(()=>parse({...first.receipt,verdict:"0".repeat(64)}),/changed/);
  assert.throws(()=>parse({...first.receipt,origins:first.receipt.origins.toReversed()}),/canonical/);
  assert.throws(()=>parse({...first.receipt,origins:[{...first.receipt.origins[0],end:999}]}),/proof end/);
  assert.throws(()=>parse({...first.receipt,version:"old"}),/version/);
});

test("recipient kit shares physical originals without losing independently reproducible reports",async()=>{
  const inputs=archive();
  const request=[{device:"north",...north},{device:"south",...south}];
  const both=await packageKits(collect(inputs),request,10000,proof(inputs));
  assert.equal(both.kits.length,2);
  assert.equal(both.pending.length,0);
  const first=unpackKit(both,"north");
  const next=unpackKit(both,"south");
  assert.ok(first.ready && next.ready);
  assert.deepEqual(first.report.periods.map(row=>row.total),[91,99,104]);
  assert.deepEqual(next.report.periods.map(row=>row.total),[60,62]);
  assert.equal(unpackKit(both,"unknown").ready,false);
  assert.ok(both.sent<first.verifiedBytes+next.verifiedBytes);
});

test("a one-byte shortage withholds the complete second kit and preserves the first",async()=>{
  const source=archive();
  const check=[{device:"north",...north},{device:"south",...south}];
  const all=await packageKits(collect(source),check,10000,proof(source));
  const limited=await packageKits(collect(source),check,all.sent-1,proof(source));
  assert.deepEqual(limited.kits.map(row=>row.device),["north"]);
  assert.equal(limited.pending[0].device,"south");
  assert.match(limited.pending[0].reason,/allowance/);
  assert.ok(unpackKit(limited,"north").ready);
  assert.equal(unpackKit(limited,"south").ready,false);
  const missing=await packageKits(collect(source),check,10000,proof(source.slice(0,1)));
  assert.equal(missing.sent,0);
  assert.ok(missing.pending.every(row=>row.reason.includes("verified")));
  assert.throws(()=>orders([check[0],check[0]]),/duplicate/);
});

test("a portable kit reports tampered material even if the outer receipt was recomputed",async()=>{
  const source=archive();
  const send=await packageKits(collect(source),[{device:"one",...north}],10000,proof(source));
  assert.throws(()=>unpackKit({...send,sent:1},"one"),/checksum/);
  const {stamp,...existing}=send;
  assert.ok(stamp);
  const changed=existing.proof.map((row,i)=>i ? row : {...row,bytes:Buffer.alloc(row.origin.end-row.origin.begin).toString("base64")});
  const body={...existing,proof:changed};
  const disguised={...body,stamp:digest(Buffer.from(JSON.stringify(body)))};
  assert.throws(()=>unpackKit(disguised,"one"),/does not match/);
});

test("replacement retains physical losses and explains the before and after impact",()=>{
  const input=archive();
  const divided=[input[0],{...input[1],bytes:input[1].bytes.subarray(0,-8)}];
  const change=replacement(divided,input[1],10000,[north,south]);
  assert.ok(change.accepted);
  assert.deepEqual(change.changed,[{page:5,was:0,now:2}]);
  assert.deepEqual(change.removedPages,[]);
  assert.deepEqual(change.checks.map(row=>[row.before,row.after]),[[true,true],[false,true]]);
  assert.ok(change.beforeDigest!==change.afterDigest);
  const short=replacement(divided,divided[1],10000,[north]);
  assert.equal(short.accepted,false);
  const wrong={source:"Samples",bytes:writeJournal(11,2,[{sequence:1,rows:[first]}])};
  assert.equal(replacement(divided,wrong,10000,[north]).accepted,false);
  const absent=affected(collect(input),"Samples",100,140);
  assert.equal(absent.after,0);
  assert.equal(absent.lost.length,8);
});

test("recovery docket keeps physical reasons, affected periods and retained inputs",()=>{
  const input=archive();
  const victim={...input[1],bytes:input[1].bytes.subarray(0,-4)};
  const state=collect([input[0],victim,{source:"Unknown",bytes:Buffer.alloc(0)}]);
  const backlog=tasks(state,1);
  assert.equal(backlog.total,2);
  assert.equal(backlog.shown[0].source,"Unknown");
  assert.equal(backlog.omitted,1);
  const summary=pages(state);
  assert.deepEqual(summary.find(row=>row.source==="Samples")!.confirmed,[4]);
  const acceptance=auditSpan(state,south,20);
  assert.equal(acceptance.complete,false);
  assert.equal(acceptance.lastCompleteBefore,null);
  assert.equal(acceptance.missing.length,2);
  assert.ok(acceptance.missing.every(row=>row.stillNeeded===1));
});

test("chronology and incident list expose disagreements without inventing records",()=>{
  const dataset=results([{...moved,newField:29},reading(72,120,21,2)]);
  const changes=chronology(dataset,90,180,30);
  const affected=changes.moves[0];
  assert.equal(affected.at,130);
  assert.equal(affected.before,11);
  assert.equal(affected.after,null);
  assert.match(affected.problem??"",/independently verified/);
  assert.equal(affected.proof.length,3);
  const known=incidents(dataset,100,150,5);
  assert.equal(known.rejected,3);
  assert.deepEqual(known.sample.map(row=>[row.reason,row.cases]),[
    ["field transfer cannot be independently verified",2],["calibration edition is not effective yet",1],
  ]);
});

test("atomic receipt persists first writer and CLI replays file evidence",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"survey-delivery-"));
  try {
    const manifest=join(dir,"input.json");
    const receipt=join(dir,"saved.json");
    const rows=[];
    for (const input of archive()) {
      const path=join(dir,input.source);
      await writeFile(path,input.bytes);
      rows.push({source:input.source,path});
    }
    await writeFile(manifest,JSON.stringify(rows));
    const created=seal(results(),north);
    assert.ok(created.sealed);
    const done=await Promise.allSettled([save(receipt,created.receipt),save(receipt,created.receipt)]);
    assert.equal(done.filter(x=>x.status==="fulfilled").length,1);
    assert.deepEqual(await load(receipt),created.receipt);
    const before=await readFile(receipt,"utf8");
    await assert.rejects(execute(["seal",manifest,"11","2","100","130","10","2","2000",receipt]),/EEXIST/);
    assert.equal(await readFile(receipt,"utf8"),before);
    const run=await execute(["replay",manifest,receipt]);
    assert.ok(run && "ok" in run && run.ok);
    assert.ok((await readdir(dir)).every(name=>!name.startsWith(".survey-")));
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
});
