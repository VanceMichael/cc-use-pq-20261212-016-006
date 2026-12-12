import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp,rm,writeFile,appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scan, writeJournal, FILE_LIMIT, digest, restoreRow } from "../src/archive/journal.js";
import { collect, openSurvey, manifest } from "../src/archive/intake.js";
import { changeEdition, compareJournals, parole } from "../src/archive/editions.js";
import { archiveAlternatives, statistics, validation } from "../src/archive/quality.js";
import { encode, decode } from "../src/fields/measurements.js";
import { archive, first, moved, reading, thermometer, water } from "../examples/trials.js";

test("different editions decode all forms and retain the original measurement boundary",()=>{
  const rows=[thermometer,first,reading(71,125,26),moved];
  const firstEdition=scan(writeJournal(5,1,[{sequence:4,rows}]));
  const secondEdition=scan(writeJournal(5,2,[{sequence:4,rows}]));
  assert.equal(firstEdition.edition,1);
  assert.equal(secondEdition.edition,2);
  assert.deepEqual(firstEdition.entries.map(row=>row.row),rows);
  assert.deepEqual(secondEdition.entries.map(row=>row.row),rows);
  assert.equal(firstEdition.entries[0].evidence.begin,22);
  assert.equal(firstEdition.entries.at(-1)!.evidence.end,firstEdition.bytes);
  assert.notEqual(firstEdition.entries[0].evidence.digest,secondEdition.entries[0].evidence.digest);
});

test("an independently corrupt page does not erase another page",()=>{
  const {bytes}=archive()[1];
  const previous=scan(bytes);
  const corrupted=Buffer.from(bytes);
  const start=previous.entries[0].evidence.begin;
  corrupted[start+3]^=1;
  const received=scan(corrupted);
  assert.deepEqual(received.acceptedPages,[5]);
  assert.equal(received.issues.length,1);
  assert.equal(received.issues[0].page,4);
  assert.equal(received.issues[0].offset,start);
  assert.equal(received.entries.length,2);
  assert.ok(received.entries.every(row=>row.page===5));
});

test("a truncated final page keeps only verifiable measurements",()=>{
  const {bytes}=archive()[1];
  const normal=scan(bytes);
  const shorter=scan(bytes.subarray(0,-1));
  assert.deepEqual(shorter.acceptedPages,[4]);
  assert.equal(shorter.entries.length,7);
  assert.equal(shorter.issues[0].page,5);
  assert.match(shorter.issues[0].reason,/boundary/);
  assert.equal(shorter.issues[0].offset,normal.entries.find(item=>item.page===5)!.evidence.begin-10);
  assert.equal(shorter.issues[0].end,bytes.length-1);
});

test("wrong edition, wrong signature, unaccounted bytes and clipping are reported at distinct stages",()=>{
  const {bytes}=archive()[0];
  const wrong=Buffer.from(bytes);
  wrong[4]=3;
  assert.equal(scan(wrong).edition,null);
  assert.equal(scan(wrong).entries.length,0);
  assert.equal(scan(bytes.subarray(0,11)).issues[0].offset,0);
  const later=Buffer.concat([bytes,Buffer.from([1,2,3])]);
  const wanted=scan(later);
  assert.deepEqual(wanted.acceptedPages,[1,3]);
  assert.equal(wanted.issues[0].offset,bytes.length);
  assert.equal(wanted.issues[0].end,later.length);
  assert.equal(scan(Buffer.alloc(FILE_LIMIT+1)).parcel,null);
});

test("invalid device adjustment values fail validation before encoding",()=>{
  assert.throws(()=>encode({...thermometer,ends:100}),/expiry/);
  assert.throws(()=>encode({...thermometer,channel:17}),/channel/);
  assert.throws(()=>encode({...first,gain:0}),/gain/);
  assert.throws(()=>encode({...first,low:200,high:100}),/maximum/);
  assert.throws(()=>encode({...moved,newField:moved.oldField}),/same field/);
  assert.throws(()=>encode(reading(71,105,40000)),/reading value/);
  const bytes=encode(first);
  assert.throws(()=>decode("calibration",bytes.subarray(0,9)),/length/);
  bytes[16]=1;
  assert.throws(()=>decode("calibration",bytes),/reserved/);
});

test("invalid page order and unsupported payload sizes cannot be written",()=>{
  assert.throws(()=>writeJournal(4,2,[]),/page count/);
  assert.throws(()=>writeJournal(0,2,[{sequence:1,rows:[first]}]),/parcel/);
  assert.throws(()=>writeJournal(8,2,[{sequence:1,rows:[]}]),/row count/);
  assert.throws(()=>writeJournal(8,1,[{sequence:4,rows:[first]},{sequence:2,rows:[water]}]),/page sequence/);
  const memory=Array.from({length:3000},(_,index)=>reading(71,104,index%100,1,index));
  assert.throws(()=>writeJournal(8,1,[{sequence:2,rows:memory}]),/page exceeds/);
});

test("physical origin permits restoration of a complete measurement only",()=>{
  const {bytes}=archive()[0];
  for (const observed of scan(bytes).entries) {
    const sample=bytes.subarray(observed.evidence.begin,observed.evidence.end);
    assert.equal(digest(sample),observed.evidence.digest);
    assert.deepEqual(restoreRow(sample),observed.row);
    assert.throws(()=>restoreRow(sample.subarray(0,-1)),/complete/);
  }
});

test("batch collection normalizes delivery order and separates real files from repeated names",()=>{
  const source=archive();
  const a=collect(source);
  const b=collect(source.toReversed());
  assert.deepEqual(a,b);
  assert.equal(a.reports.length,2);
  assert.equal(a.records.filter(row=>row.row.kind==="reading").length,9);
  assert.equal(a.records[0].origin.source,"Registry");
  assert.equal(a.bytes,source[0].bytes.length+source[1].bytes.length);
  assert.throws(()=>collect([source[0],source[0]]),/duplicate/);
  assert.throws(()=>collect([{...source[0],source:"../drop"}]),/source name/);
});

test("version conversion is based on complete verified pages and preserves semantics",()=>{
  const fixture=archive()[0];
  const converted=changeEdition(fixture.bytes,2);
  assert.ok(converted.converted);
  assert.equal(converted.parcel,21);
  assert.equal(converted.pages,2);
  const comparison=compareJournals(fixture.bytes,converted.data);
  assert.ok(comparison.compared && comparison.equivalent);
  assert.deepEqual(comparison.pages.map(row=>row.page),[1,3]);
  assert.notDeepEqual(comparison.pages[0].evidenceBefore,comparison.pages[0].evidenceAfter);
  assert.equal(changeEdition(fixture.bytes.subarray(0,-2),2).converted,false);
  assert.equal(compareJournals(fixture.bytes,archive()[1].bytes).compared,false);
});

test("inventory can distinguish independent copies, unreadable and partial sources",()=>{
  const inputs=archive();
  const clipped={source:"Short",bytes:inputs[1].bytes.subarray(0,-2)};
  const unknown={source:"Unknown",bytes:Buffer.from("not a journal")};
  const survey=collect([...inputs,clipped,unknown]);
  const summary=statistics(survey,2);
  assert.equal(summary.totals.partial,1);
  assert.equal(summary.totals.unknown,1);
  assert.equal(summary.totals.fullyVerified,2);
  assert.equal(summary.omitted,2);
  assert.equal(validation("unknown",unknown.bytes).tag,"unknown");
  const record=parole(survey,22);
  assert.equal(record.copies,2);
  assert.deepEqual(record.pages.map(row=>row.sources),[["Samples","Short"],["Samples"]]);
  const alternatives=archiveAlternatives("parcel",[inputs[1].bytes,inputs[1].bytes,clipped.bytes]);
  assert.deepEqual(alternatives.groups[0].copies,[{count:2,inputs:[0,1]}]);
  assert.equal(alternatives.unreadable.length,1);
});

test("bounded files permit verified proof and hold a source changed after intake",async()=>{
  const directory=await mkdtemp(join(tmpdir(),"fields-archive-"));
  try {
    const path=join(directory,"original");
    const list=join(directory,"manifest.json");
    const data=archive()[0];
    await writeFile(path,data.bytes);
    await writeFile(list,JSON.stringify([{source:data.source,path}]));
    const handle=await openSurvey(await manifest(list));
    const origin=handle.survey.records[0].origin;
    const found=await handle.locate(origin);
    assert.ok(found);
    assert.equal(digest(found),origin.digest);
    assert.equal(await handle.locate({...origin,digest:"0".repeat(64)}),null);
    assert.equal(await handle.locate({...origin,end:FILE_LIMIT}),null);
    await appendFile(path,Buffer.alloc(FILE_LIMIT));
    assert.equal(await handle.locate(origin),null);
    await assert.rejects(openSurvey(await manifest(list)),/allowed size/);
  } finally {
    await rm(directory,{recursive:true,force:true});
  }
});
