import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { BATCH_LIMIT, FILE_LIMIT } from "./archive/journal.js";
import { read, manifest, openSurvey } from "./archive/intake.js";
import { changeEdition, compareJournals, parole } from "./archive/editions.js";
import { statistics, validation } from "./archive/quality.js";
import { difference, history, materiality } from "./survey/calibration-review.js";
import { comparePeriods, compareSensors, measuringRange, samplesByDevice } from "./survey/concordance.js";
import { coverage, request } from "./survey/coverage.js";
import { auditDevices, lookForGaps, operation, traceDevice } from "./survey/ledger.js";
import { Registry } from "./survey/registry.js";
import { overlap, readiness, stations } from "./survey/rounds.js";
import { affected, pages, replacement } from "./reports/recovery.js";
import { load, replay, save, seal } from "./reports/receipt.js";
import { auditSpan, chooseTime, chronology, incidents, tasks } from "./reports/workbench.js";
import { packageKits, unpackKit } from "./reports/field-kit.js";
import { reconcile } from "./reports/review.js";

const commands=new Map([
 ["intake",""],["statistics","LIMIT"],["parcel","PARCEL"],["requests","LIMIT"],
 ["coverage","FIELD CHANNEL START END INTERVAL MINIMUM"],
 ["overview","START END MINIMUM"],["replay","RECEIPT"],["seal","FIELD CHANNEL START END INTERVAL MINIMUM BUDGET RECEIPT"],
 ["trace","DEVICE START END LIMIT"],["operation","DEVICE START END"],["calibrations","DEVICE START END"],
 ["comparison","DEVICE OLD NEW AT RAW"],["warnings","FIELD CHANNEL START END LOW HIGH"],
 ["membership","AT LIMIT"],["consistency","START END LIMIT"],["incidents","START END LIMIT"],
 ["audit","FIELD CHANNEL START END INTERVAL MINIMUM LIMIT"],["gaps","CHANNEL START END INTERVAL MINIMUM"],
 ["source-impact","SOURCE START END"],["replacement","SOURCE PATH BYTES CRITERIA"],
 ["range","FIELD CHANNEL START END WIDTH"],
 ["by-device","START END LIMIT"], ["concordance","FIELD CHANNEL SENSOR OTHER START END TOLERANCE"],
 ["compare-periods","OTHER_MANIFEST FIELD CHANNEL START END"],
 ["worklist","CRITERIA"],["overlap","LEFT_CRITERIA RIGHT_CRITERIA"],["kit","ORDERS BYTES OUTPUT"],
 ["review","PRIOR_MANIFEST START END"],
]);
const help=[...[...commands].map(([label,arguments_])=>"  "+label+" MANIFEST "+arguments_),
  "  status JOURNAL","  transcode JOURNAL VERSION OUTPUT","  compare FIRST SECOND","  unpack-kit FILE DEVICE"].join("\n");
const decoder=new TextDecoder("utf-8",{fatal:true});

function integer(raw:string) {
  if (!/^-?[0-9]+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new RangeError("expected whole number");
  return Number(raw);
}
function criteria(args:string[]) {
  const [field,channel,from,to,step,require]=args.map(chooseTime);
  return request({field,channel,from,to,step,require});
}
async function jsonFile(path:string,budget=32768) {
  return JSON.parse(decoder.decode(await read(path,budget))) as unknown;
}
function many(raw:unknown) {
  if (!Array.isArray(raw) || raw.length>48 || !raw.length) throw new RangeError("invalid criteria list");
  return raw.map(row=>request(row));
}

export async function execute(argv:string[]) {
  const [name,path,...rest]=argv;
  if (!name || name==="--help") return {usage:help};
  if (!path) throw new RangeError("missing input path");
  if (name==="status" && !rest.length) return validation(path,await read(path,FILE_LIMIT));
  if (name==="compare" && rest.length===1) return compareJournals(await read(path,FILE_LIMIT),await read(rest[0],FILE_LIMIT));
  if (name==="unpack-kit" && rest.length===1) return unpackKit(await jsonFile(path,8*1024*1024),rest[0]);
  if (name==="transcode" && rest.length===2) {
    const version=integer(rest[0]);
    if (version!==1 && version!==2) throw new RangeError("unsupported journal edition");
    const converted=changeEdition(await read(path,FILE_LIMIT),version);
    if (!converted.converted) return converted;
    await writeFile(rest[1],converted.data,{flag:"wx",mode:0o600});
    const {data:_written,...result}=converted;
    return result;
  }
  const expected=commands.get(name);
  if (expected===undefined || (expected ? expected.split(" ").length : 0)!==rest.length) {
    throw new RangeError("unknown command or wrong arguments\n"+help);
  }
  const {survey,input,locate}=await openSurvey(await manifest(path));
  if (name==="intake") return pages(survey);
  if (name==="requests") return tasks(survey,integer(rest[0]));
  if (name==="statistics") return statistics(survey,integer(rest[0]));
  if (name==="parcel") return parole(survey,integer(rest[0]));
  if (name==="coverage") return coverage(survey,criteria(rest));
  if (name==="replay") return replay(survey,await load(rest[0]),locate);
  if (name==="seal") {
    const result=seal(survey,criteria(rest.slice(0,6)),integer(rest[6]));
    if (result.sealed) await save(rest[7],result.receipt);
    return result;
  }
  if (name==="kit") {
    const result=await packageKits(survey,await jsonFile(rest[0]),integer(rest[1]),locate);
    await writeFile(rest[2],JSON.stringify(result),{flag:"wx",mode:0o600});
    return {sent:result.sent,assigned:result.kits.map(row=>row.device),pending:result.pending};
  }
  if (name==="source-impact") return affected(survey,rest[0],chooseTime(rest[1]),chooseTime(rest[2]));
  if (name==="replacement") {
    const [source,next,max,checks]=rest;
    const budget=integer(max);
    if (budget<1 || budget>BATCH_LIMIT) throw new RangeError("invalid intake limit");
    return replacement(input,{source,bytes:await read(next,FILE_LIMIT)},budget,many(await jsonFile(checks)));
  }
  if (name==="worklist") return readiness(survey,many(await jsonFile(rest[0])));
  if (name==="overlap") return overlap(survey,many([await jsonFile(rest[0])])[0],many([await jsonFile(rest[1])])[0]);
  if (name==="audit") return auditSpan(survey,criteria(rest.slice(0,6)),integer(rest[6]));

  if (name==="compare-periods") {
    const other=await openSurvey(await manifest(rest[0]));
    const [field,channel,from,to]=rest.slice(1).map(integer);
    return comparePeriods(survey,other.survey,{field,channel},from,to);
  }
  if (name==="review") {
    const previous=await openSurvey(await manifest(rest[0]));
    return reconcile(previous.survey,survey,integer(rest[1]),integer(rest[2]));
  }
  const args=rest.map(integer);
  const [a,b,c,d,e,f]=args;
  if (name==="range") return measuringRange(survey,a,b,c,d,e);
  if (name==="by-device") return samplesByDevice(survey,a,b,c);
  if (name==="concordance") return compareSensors(survey,a,b,c,d,e,f,args[6]);
  if (name==="overview") return stations(survey,a,b,c);
  if (name==="trace") return traceDevice(survey,a,b,c,d);
  if (name==="warnings") return materiality(survey,a,b,c,d,e,f);
  if (name==="membership") return auditDevices(survey,a,b);
  if (name==="consistency") return chronology(survey,a,b,c);
  if (name==="incidents") return incidents(survey,a,b,c);
  if (name==="gaps") return lookForGaps(survey,a,b,c,d,e);
  const registry=new Registry(survey);
  if (name==="calibrations") return history(registry,a,b,c);
  if (name==="comparison") return difference(registry,a,b,c,d,e);
  return operation(registry,a,b,c);
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  execute(process.argv.slice(2)).then(result=>console.log(JSON.stringify(result))).catch((error:unknown)=>{
    console.error(error instanceof Error ? error.message : "could not finish survey review");
    process.exitCode=1;
  });
}
