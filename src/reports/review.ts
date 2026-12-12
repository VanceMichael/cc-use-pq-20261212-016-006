import { BATCH_LIMIT } from "../archive/journal.js";
import type { Origin, Survey } from "../archive/intake.js";
import { distinct, Registry } from "../survey/registry.js";
import { interpret, interval } from "../survey/readings.js";

type Key = string;
type Outcome = "recognized" | "added" | "withdrawn" | "unresolved";
export type ReadingReview = {
  serial: number;
  time: number;
  ordinal: number;
  outcome: Outcome;
  point: { field: number; channel: number } | null;
  value: number | null;
  failure: string | null;
  sources: Origin[];
  newEvidence: Origin[];
};
export type Reconciliation = {
  from: number;
  to: number;
  priorBytes: number;
  currentBytes: number;
  combinedBytes: number;
  batchLimit: number;
  counts: Record<Outcome, number>;
  readings: ReadingReview[];
};

function identity(serial: number, time: number, ordinal: number): Key {
  return serial + ":" + time + ":" + ordinal;
}

function originKey(item: Origin) {
  return [item.source, item.parcel, item.page, item.begin, item.end, item.digest].join(":");
}

type Stage = {
  accepted: Map<Key, ReturnType<typeof interpret>["accepted"][number]>;
  rejected: Map<Key, ReturnType<typeof interpret>["rejected"][number]>;
  origins: Map<Key, Origin[]>;
};

function stage(survey: Survey, from: number, to: number): Stage {
  const evaluated = interpret(survey, new Registry(survey), from, to);
  const accepted = new Map(evaluated.accepted.map(row =>
    [identity(row.reading.serial, row.reading.time, row.reading.ordinal), row]));
  const rejected = new Map(evaluated.rejected.map(row =>
    [identity(row.serial, row.time, row.ordinal), row]));
  const origins = new Map<Key, Origin[]>();
  for (const row of evaluated.accepted) {
    origins.set(identity(row.reading.serial, row.reading.time, row.reading.ordinal), row.proof);
  }
  for (const row of evaluated.rejected) origins.set(identity(row.serial, row.time, row.ordinal), row.proof);
  return { accepted, rejected, origins };
}

/**
 * Reconcile two offline intakes of the same inspection window: the intake that was
 * already reviewed (prior) and the intake in hand now (current). Every reading keeps
 * the observation conditions of the intake that judges it, so newly arrived proof can
 * add or re-confirm readings but can never be written back into the older decision.
 */
export function reconcile(prior: Survey, current: Survey, from: number, to: number): Reconciliation {
  interval(from, to);
  const combinedBytes = prior.bytes + current.bytes;
  if (combinedBytes > BATCH_LIMIT) throw new RangeError("combined offline inputs exceed the batch allowance");
  const before = stage(prior, from, to);
  const after = stage(current, from, to);
  const readings: ReadingReview[] = [];
  const keys = new Set<Key>([...before.accepted.keys(), ...before.rejected.keys(),
    ...after.accepted.keys(), ...after.rejected.keys()]);
  for (const key of keys) {
    const oldRow = before.accepted.get(key);
    const newRow = after.accepted.get(key);
    const newFailure = after.rejected.get(key);
    const previousProof = new Set((before.origins.get(key) ?? []).map(originKey));
    const currentProof = after.origins.get(key) ?? [];
    const newEvidence = distinct(currentProof.filter(item => !previousProof.has(originKey(item))));
    const sources = distinct([...(before.origins.get(key) ?? []), ...currentProof]);
    const [serialText, timeText, ordinalText] = key.split(":");
    const serial = Number(serialText);
    const time = Number(timeText);
    const ordinal = Number(ordinalText);
    if (newRow) {
      readings.push({
        serial, time, ordinal,
        outcome: oldRow ? "recognized" : "added",
        point: { field: newRow.field, channel: newRow.channel },
        value: newRow.value, failure: null, sources, newEvidence,
      });
    } else if (newFailure) {
      readings.push({
        serial, time, ordinal,
        outcome: oldRow ? "withdrawn" : "unresolved",
        point: null, value: null, failure: newFailure.reason, sources, newEvidence,
      });
    }
  }
  readings.sort((a, b) => a.time - b.time || a.serial - b.serial || a.ordinal - b.ordinal);
  const counts: Record<Outcome, number> = { recognized: 0, added: 0, withdrawn: 0, unresolved: 0 };
  for (const row of readings) counts[row.outcome]++;
  return {
    from, to, priorBytes: prior.bytes, currentBytes: current.bytes,
    combinedBytes, batchLimit: BATCH_LIMIT, counts, readings,
  };
}
