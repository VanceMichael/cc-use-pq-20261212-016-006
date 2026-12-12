import assert from "node:assert/strict";
import test from "node:test";
import { collect } from "../src/archive/intake.js";
import { coverage, contrast, request } from "../src/survey/coverage.js";
import { Registry } from "../src/survey/registry.js";
import { interpret } from "../src/survey/readings.js";
import { difference, history, materiality } from "../src/survey/calibration-review.js";
import { comparePeriods, compareSensors, measuringRange, samplesByDevice } from "../src/survey/concordance.js";
import { auditDevices, lookForGaps,operation,traceDevice } from "../src/survey/ledger.js";
import { overlap,readiness,stations,timeline } from "../src/survey/rounds.js";
import { archive,first,moved,north,reading,results,second,thermometer,south } from "../examples/trials.js";

test("inspection intervals apply calibration and distinct field assignment at exact boundaries",()=>{
  const extraction=results();
  const a=coverage(extraction,north), b=coverage(extraction,south);
  assert.equal(a.complete,true);
  assert.equal(b.complete,true);
  assert.deepEqual(a.periods.map(row=>[row.start,row.end,row.accepted,row.total]),
    [[100,110,2,91],[110,120,2,99],[120,130,2,104]]);
  assert.deepEqual(b.periods.map(row=>[row.start,row.accepted,row.total]),[[130,1,60],[140,1,62]]);
  assert.ok(a.periods[0].proof.some(row=>row.source==="Registry"));
  assert.ok(b.periods[0].proof.some(row=>row.source==="Samples" && row.page===5));
  assert.equal(a.sourceProblems,0);
});

test("before and after a handoff use independently verified interval history",()=>{
  const index=new Registry(results());
  const prior=index.membership(71,129);
  const after=index.membership(71,130);
  assert.ok(prior.known && after.known);
  assert.equal(prior.field,11);
  assert.equal(after.field,12);
  assert.ok(after.sources.length>prior.sources.length);
  assert.equal(index.membership(71,99).known,false);
  assert.equal(index.membership(71,200).known,false);
  const timeline=operation(index,71,90,210);
  assert.ok(timeline.found);
  assert.deepEqual(timeline.intervals.map(row=>[row.from,row.to,row.decision.known ? row.decision.field : null]),
    [[90,100,null],[100,130,11],[130,200,12],[200,210,null]]);
  assert.equal(operation(index,1000,90,210).found,false);
});

test("a contradictory handoff leaves later facts unresolved, not previously established facts",()=>{
  const another={...moved,newField:15};
  const data=results([another]);
  const index=new Registry(data);
  assert.ok(index.membership(71,129).known);
  const after=index.membership(71,130);
  assert.equal(after.known,false);
  if (!after.known) assert.match(after.reason,/cannot be independently verified/);
  assert.equal(coverage(data,north).complete,true);
  assert.equal(coverage(data,south).complete,false);
  const audit=auditDevices(data,140,1);
  assert.equal(audit.counts.inactive,1);
  assert.equal(audit.findings[0].serial,71);
  assert.ok(audit.findings[0].origins.some(row=>row.source==="Revision"));
});

test("competing device registrations do not borrow a different device's calibration",()=>{
  const data=results([{...thermometer,field:16}]);
  const index=new Registry(data);
  const date=index.membership(71,105);
  assert.equal(date.known,false);
  assert.equal(date.sources.length,2);
  assert.equal(index.calibration(71,1,105).known,false);
  const checks=interpret(data,index,100,129);
  assert.deepEqual(checks.rejected.map(row=>row.serial),[71,71,71]);
  assert.ok(checks.rejected.every(row=>row.reason.includes("conflicting")));
  assert.equal(checks.accepted.filter(row=>row.reading.serial===72).length,3);
});

test("same report and revision counts only once; a conflicting raw value prevents use",()=>{
  const extra=[reading(71,105,20),reading(72,105,24)];
  const data=results(extra);
  const observed=interpret(data,new Registry(data),100,110);
  assert.equal(observed.accepted.length,1);
  assert.equal(observed.accepted[0].reading.serial,71);
  assert.ok(observed.accepted[0].proof.some(row=>row.source==="Revision"));
  assert.equal(observed.rejected.length,1);
  assert.equal(observed.rejected[0].serial,72);
  assert.match(observed.rejected[0].reason,/copies disagree/);
  assert.equal(coverage(data,north).periods[0].status,"missing");
  assert.equal(coverage(data,north).periods[0].rejected,1);
});

test("calibration revision and an unverified historical change are not silently swapped",()=>{
  const data=results([reading(71,119,21,2),reading(71,110,101)]);
  const registry=new Registry(data);
  assert.equal(registry.calibration(71,2,119).known,false);
  assert.equal(registry.calibration(71,2,125).known,true);
  const list=traceDevice(data,71,100,121,9);
  assert.equal(list.rejected,2);
  assert.equal(list.details.find(row=>row.time===110)?.failure,"raw reading outside the verified calibration range");
  assert.equal(list.details.find(row=>row.time===119)?.failure,"calibration edition is not effective yet");
  const normalized=difference(registry,71,1,2,130,27);
  assert.equal(normalized.delta,-12);
  assert.deepEqual(normalized.copies.map(row=>row.value),[66,54]);
  assert.equal(difference(registry,71,1,2,120,27).delta,null);
});

test("a later calibration conflict is visible at the moment it becomes effective",()=>{
  const dataset=results([{...second,gain:4,starts:140}]);
  const registry=new Registry(dataset);
  const timeline=history(registry,71,120,160);
  assert.ok(timeline.known);
  assert.equal(timeline.conflicts.length,1);
  assert.equal(timeline.conflicts[0].at,140);
  assert.equal(timeline.conflicts[0].origins.length,2);
  assert.ok(registry.calibration(71,2,135).known);
  assert.equal(registry.calibration(71,2,145).known,false);
  assert.equal(coverage(dataset,south).periods[0].accepted,1);
  assert.equal(coverage(dataset,south).periods[1].rejected,1);
});

test("the scale and interval contracts are explicit and no outside observation is counted",()=>{
  const dataset=results();
  assert.throws(()=>request({...north,step:0}),/inspection step/);
  assert.throws(()=>request({...north,to:100}),/inspection ends/);
  assert.throws(()=>request({...north,to:1000,step:1}),/too many intervals/);
  const checked=interpret(dataset,new Registry(dataset),105,115);
  assert.equal(checked.rejected.length,0);
  assert.equal(checked.accepted.length,2);
  assert.ok(checked.accepted.every(row=>row.reading.time===105));
  const separate=coverage(dataset,{...north,to:128});
  assert.deepEqual(separate.periods.map(row=>[row.start,row.end, row.accepted]),[[100,110,2],[110,120,2],[120,128,2]]);
});

test("comparison exposes attributable changes without relabeling the old inspection",()=>{
  const before=results();
  const after=results([reading(71,105,21)]);
  const change=contrast(before,after,north);
  assert.equal(change.before,true);
  assert.equal(change.after,false);
  assert.equal(change.changed.length,1);
  assert.deepEqual(change.changed[0].old,{readings:2,total:91,status:"complete"});
  assert.deepEqual(change.changed[0].updated,{readings:1,total:46,status:"missing"});
  const events=comparePeriods(before,after,{field:11,channel:2},100,130);
  assert.equal(events.unchanged,5);
  assert.equal(events.missing[0].reading.serial,71);
  assert.equal(events.altered.length,0);
});

test("warning report separates confirmed threshold readings from unresolved measurements",()=>{
  const dataset=results([reading(71,105,100),reading(72,122,-10)]);
  const warning=materiality(dataset,11,2,100,130,40,49);
  assert.equal(warning.accepted,6);
  assert.equal(warning.notMeasured.length,1);
  assert.equal(warning.notMeasured[0].serial,71);
  assert.deepEqual(warning.verifiedNotices.map(row=>[row.time,row.value]),[[115,51],[122,-20],[125,54],[125,50]]);
  assert.ok(warning.verifiedNotices.every(row=>row.proof.length>=3));
  assert.throws(()=>materiality(dataset,11,2,100,130,40,39),/warning/);
});

test("unverified gaps, readiness and physical overlap use their own observation scopes",()=>{
  const data=results();
  const summaries=stations(data,100,150,2);
  assert.deepEqual(summaries.regions.map(row=>[row.field,row.channel,row.readings,row.complete]),[[11,2,6,true],[12,2,2,true],[13,3,1,false]]);
  const confirmed=readiness(data,[north,south,{...north,require:3}]);
  assert.equal(confirmed.ready,2);
  assert.equal(confirmed.held,1);
  assert.equal(confirmed.outputs[2].missing.length,3);
  assert.throws(()=>readiness(data,[north,north]),/duplicate/);
  const counts=overlap(data,north,south);
  assert.ok(counts.common.length>0);
  assert.ok(counts.firstOnly>counts.secondOnly);
  const gaps=lookForGaps(data,2,120,150,10,1);
  assert.equal(gaps.totalSamples,4);
  assert.ok(gaps.missing.some(row=>row.field===11 && row.start===130));
  assert.equal(timeline(data,[{field:12,channel:2}],130,150,10).rows[0].values[1].average,62);
});

test("adjacent sensor comparison, histogram and per-device audit account for actual samples",()=>{
  const data=results();
  const compared=compareSensors(data,11,2,71,72,100,130,1);
  assert.equal(compared.equal,1);
  assert.deepEqual(compared.different.map(row=>[row.at,row.valueFirst,row.valueSecond]),[[115,51,48],[125,54,50]]);
  assert.equal(compared.unpaired.length,0);
  const histogram=measuringRange(data,11,2,100,130,5);
  assert.deepEqual(histogram.cells.map(row=>[row.lower,row.count]),[[45,3],[50,3]]);
  const counts=samplesByDevice(data,100,150,2);
  assert.deepEqual(counts.rows.map(row=>[row.device,row.accepted,row.fields]),[[71,5,[11,12]],[72,3,[11]]]);
  assert.equal(counts.omitted,1);
  const absent=compareSensors(data,12,2,71,72,130,150,10);
  assert.equal(absent.equal,0);
  assert.equal(absent.unpaired.length,2);
});

test("loader clips a page without changing a disjoint field report",()=>{
  const original=archive();
  const changed=collect([{...original[1],bytes:original[1].bytes.subarray(0,-2)},original[0]]);
  const northReport=coverage(changed,north);
  const southReport=coverage(changed,south);
  assert.equal(northReport.complete,true);
  assert.equal(southReport.complete,false);
  assert.ok(southReport.periods.every(row=>row.accepted===0));
  assert.equal(northReport.sourceProblems,1);
  assert.equal(southReport.sourceProblems,1);
});
