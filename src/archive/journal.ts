import { createHash } from "node:crypto";
import { KINDS, encode, decode, whole, type Record } from "../fields/measurements.js";

const MAGIC = Buffer.from("FGJ2");
const HEADER = 12;
const LEAD = 10;
const PAYLOAD = 20000;
const ROWS = 4096;
export const FILE_LIMIT = 2 * 1024 * 1024;
export const BATCH_LIMIT = 16 * 1024 * 1024;
export type Edition = 1 | 2;
export type Page = { sequence: number; rows: Record[] };
export type Position = { begin: number; end: number; digest: string };
export type Item = { row: Record; page: number; index: number; evidence: Position };
export type Receipt = { edition: Edition | null; parcel: number | null; bytes: number; acceptedPages: number[];
  entries: Item[]; issues: { page: number | null; offset: number; end: number; reason: string }[] };

export function digest(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

function short(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest().readUInt32LE();
}

function payload(rows: Record[], edition: Edition) {
  whole(rows.length,1,ROWS,"page row count");
  const packed = [];
  let length = 0;
  for (const row of rows) {
    const tag = KINDS.indexOf(row.kind);
    if (tag < 0) throw new RangeError("unrecognized measurement");
    const body = encode(row);
    const mark = Buffer.alloc(3);
    mark[0] = edition === 1 ? 0x30+tag : tag;
    mark.writeUInt16LE(body.length,1);
    length += body.length+mark.length;
    if (length > PAYLOAD) throw new RangeError("page exceeds its allowed byte budget");
    packed.push(mark,body);
  }
  return Buffer.concat(packed,length);
}

export function writeJournal(parcel: number, edition: Edition, pages: Page[]) {
  whole(parcel,1,65535,"parcel identifier");
  whole(edition,1,2,"edition");
  whole(pages.length,1,ROWS,"page count");
  const header = Buffer.alloc(HEADER);
  MAGIC.copy(header);
  header[4]=edition;
  header.writeUInt16LE(parcel,6);
  header.writeUInt16LE(pages.length,8);
  header.writeUInt16LE(short(header.subarray(0,10)) & 65535,10);
  const parts = [header];
  let size = HEADER;
  let previous = 0;
  for (const page of pages) {
    const key = whole(page.sequence,previous+1,65535,"page sequence");
    const data = payload(page.rows,edition);
    const lead = Buffer.alloc(LEAD);
    lead.writeUInt16LE(key);
    lead.writeUInt16LE(page.rows.length,2);
    lead.writeUInt16LE(data.length,4);
    lead.writeUInt32LE(short(data),6);
    size += LEAD+data.length;
    if (size > FILE_LIMIT) throw new RangeError("journal byte allowance exceeded");
    parts.push(lead,data);
    previous = key;
  }
  return Buffer.concat(parts,size);
}

export function restoreRow(bytes:Buffer) {
  if (bytes.length<3 || bytes.readUInt16LE(1)!==bytes.length-3) {
    throw new RangeError("proof does not contain a complete measurement");
  }
  const mark=bytes[0];
  const kind=KINDS[mark>=0x30 ? mark-0x30 : mark];
  if (!kind) throw new RangeError("unknown measurement proof kind");
  return decode(kind,bytes.subarray(3));
}

export function scan(bytes: Buffer): Receipt {
  const result: Receipt = {edition:null, parcel:null, bytes:bytes.length,acceptedPages:[],entries:[],issues:[]};
  const problem=(page: number | null, offset: number, end: number, reason: string) => result.issues.push({page,offset,end,reason});
  if (bytes.length < HEADER || bytes.length > FILE_LIMIT || !MAGIC.equals(bytes.subarray(0,4))) {
    problem(null,0,Math.min(bytes.length,HEADER),"header or byte count outside supported journal format");
    return result;
  }
  const edition=bytes[4], parcel=bytes.readUInt16LE(6), count=bytes.readUInt16LE(8);
  if ((edition!==1 && edition!==2) || bytes[5] || !parcel || !count || count>ROWS
      || (short(bytes.subarray(0,10)) & 65535)!==bytes.readUInt16LE(10)) {
    problem(null,0,HEADER,"journal header cannot be verified");
    return result;
  }
  result.edition=edition;
  result.parcel=parcel;
  let offset = HEADER;
  let previous = 0;
  for (let k=0;k<count;k++) {
    const start = offset;
    if (offset+LEAD>bytes.length) {
      problem(null,start,bytes.length,"incomplete page lead");
      return result;
    }
    const sequence = bytes.readUInt16LE(offset);
    const expected = bytes.readUInt16LE(offset+2);
    const span = bytes.readUInt16LE(offset+4);
    const sum = bytes.readUInt32LE(offset+6);
    const first = offset+LEAD;
    const end = first+span;
    if (sequence<=previous || !expected || expected>ROWS || span<3 || span>PAYLOAD || end>bytes.length) {
      problem(sequence,start,bytes.length,"remaining page boundary cannot be verified");
      return result;
    }
    offset=end;
    previous=sequence;
    const data=bytes.subarray(first,end);
    if (short(data)!==sum) {
      problem(sequence,first,end,"page has an inconsistent checksum");
      continue;
    }
    const observed: Item[]=[];
    let cursor=first;
    while (cursor<end && observed.length<expected) {
      if (cursor+3>end) break;
      const tag=bytes[cursor]-(edition===1 ? 0x30 : 0);
      const kind=KINDS[tag];
      const body=cursor+3;
      const next=body+bytes.readUInt16LE(cursor+1);
      if (!kind || next>end || next===body) break;
      try {
        const material=bytes.subarray(cursor,next);
        observed.push({row:decode(kind,bytes.subarray(body,next)),page:sequence,index:observed.length,
          evidence:{begin:cursor,end:next,digest:digest(material)}});
        cursor=next;
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        break;
      }
    }
    if (cursor!==end || observed.length!==expected) {
      problem(sequence,cursor,end,"a measurement cannot be decoded within its page");
      continue;
    }
    result.acceptedPages.push(sequence);
    for (const item of observed) result.entries.push(item);
  }
  if (offset<bytes.length) problem(null,offset,bytes.length,"unaccounted bytes after journal pages");
  return result;
}
