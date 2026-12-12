export const KINDS = ["device", "calibration", "reading", "handoff"] as const;
export const MAX_TIME = 4_000_000_000;
export type Device = { kind: "device"; serial: number; field: number; channel: number; starts: number; ends: number };
export type Calibration = { kind: "calibration"; serial: number; version: number; starts: number; gain: number; zero: number; low: number; high: number };
export type Reading = { kind: "reading"; serial: number; version: number; time: number; ordinal: number; raw: number };
export type Handoff = { kind: "handoff"; serial: number; time: number; oldField: number; newField: number };
export type Record = Device | Calibration | Reading | Handoff;

export function whole(value: number, least: number, most: number, subject: string) {
  if (!Number.isSafeInteger(value) || value < least || value > most) throw new RangeError(subject + " outside its allowed range");
  return value;
}

function serial(value: number) {
  return whole(value, 1, 65535, "device number");
}

function time(value: number) {
  return whole(value, 0, MAX_TIME, "survey time");
}

export function encode(record: Record) {
  serial(record.serial);
  switch (record.kind) {
    case "device": {
      const out = Buffer.alloc(13);
      out.writeUInt16BE(record.serial);
      out.writeUInt16BE(whole(record.field, 1, 4096, "registered field"), 2);
      out[4] = whole(record.channel, 1, 16, "measuring channel");
      out.writeUInt32BE(time(record.starts), 5);
      out.writeUInt32BE(whole(record.ends, record.starts+1, MAX_TIME, "registration expiry"), 9);
      return out;
    }
    case "calibration": {
      const out = Buffer.alloc(18);
      out.writeUInt16BE(record.serial);
      out.writeUInt16BE(whole(record.version, 1, 65535, "calibration revision"), 2);
      out.writeUInt32BE(time(record.starts), 4);
      out.writeInt16BE(whole(record.gain, 1, 16000, "calibration gain"), 8);
      out.writeInt16BE(whole(record.zero, -32000, 32000, "calibration zero"), 10);
      out.writeInt16BE(whole(record.low, -32768, 32767, "raw minimum"), 12);
      out.writeInt16BE(whole(record.high, record.low+1, 32767, "raw maximum"), 14);
      return out;
    }
    case "reading": {
      const out = Buffer.alloc(12);
      out.writeUInt16BE(record.serial);
      out.writeUInt16BE(whole(record.version, 1, 65535, "reading calibration"), 2);
      out.writeUInt32BE(time(record.time), 4);
      out.writeUInt16BE(whole(record.ordinal, 0, 65535, "reading index"), 8);
      out.writeInt16BE(whole(record.raw, -32768, 32767, "reading value"), 10);
      return out;
    }
    case "handoff": {
      if (record.oldField === record.newField) throw new RangeError("handoff retains the same field");
      const out = Buffer.alloc(10);
      out.writeUInt16BE(record.serial);
      out.writeUInt32BE(time(record.time), 2);
      out.writeUInt16BE(whole(record.oldField, 1, 4096, "old field"), 6);
      out.writeUInt16BE(whole(record.newField, 1, 4096, "new field"), 8);
      return out;
    }
  }
}

export function decode(kind: Record["kind"], bytes: Buffer): Record {
  const sizes = { device: 13, calibration: 18, reading: 12, handoff: 10 };
  if (bytes.length !== sizes[kind]) throw new RangeError("incorrect measurement record length");
  const serial = bytes.readUInt16BE();
  let fact: Record;
  switch (kind) {
    case "device":
      fact = {kind,serial,field:bytes.readUInt16BE(2),channel:bytes[4],starts:bytes.readUInt32BE(5),ends:bytes.readUInt32BE(9)};
      break;
    case "calibration":
      if (bytes.readUInt16BE(16) !== 0) throw new RangeError("invalid calibration reserved bytes");
      fact = {kind,serial,version:bytes.readUInt16BE(2),starts:bytes.readUInt32BE(4),gain:bytes.readInt16BE(8),
        zero:bytes.readInt16BE(10),low:bytes.readInt16BE(12),high:bytes.readInt16BE(14)};
      break;
    case "reading":
      fact = {kind,serial,version:bytes.readUInt16BE(2),time:bytes.readUInt32BE(4),ordinal:bytes.readUInt16BE(8),raw:bytes.readInt16BE(10)};
      break;
    case "handoff":
      fact = {kind,serial,time:bytes.readUInt32BE(2),oldField:bytes.readUInt16BE(6),newField:bytes.readUInt16BE(8)};
      break;
  }
  encode(fact);
  return fact;
}
