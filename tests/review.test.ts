import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BATCH_LIMIT, writeJournal } from "../src/archive/journal.js";
import { collect } from "../src/archive/intake.js";
import { reconcile, type Reconciliation } from "../src/reports/review.js";
import { execute } from "../src/main.js";
import { archive, moved, reading, water } from "../examples/trials.js";

function reviewed() {
  return collect(archive());
}

function currentIntake() {
  // Calibration original received only after the device had already moved:
  // it can now confirm readings, but it cannot be back-filled into the earlier report.
  const lateCalibration = { source: "LateCal", bytes: writeJournal(27, 2, [{ sequence: 1, rows: [
    { ...water, serial: 72, version: 2, starts: 105 },
    reading(72, 108, 30, 2),
  ] }]) };
  // The second card carries an early textual time, yet its transfer points at another
  // field: physical source and measuring point cannot be reconciled.
  const doubtfulCard = { source: "DoubtCard", bytes: writeJournal(28, 2, [{ sequence: 1, rows: [
    { ...moved, newField: 15 },
    reading(71, 132, 5, 2, 8),
  ] }]) };
  return collect([...archive(), lateCalibration, doubtfulCard]);
}

function index(report: Reconciliation, serial: number, time: number, ordinal = 1) {
  const found = report.readings.find(row =>
    row.serial === serial && row.time === time && row.ordinal === ordinal);
  assert.ok(found, `missing reading ${serial}@${time}`);
  return found;
}

test("reconciliation separates recognized, newly confirmable, withdrawn and still unproven readings", () => {
  const report = reconcile(reviewed(), currentIntake(), 100, 150);
  assert.deepEqual(report.counts, { recognized: 7, added: 1, withdrawn: 2, unresolved: 1 });
  assert.equal(report.readings.length, 11);
  assert.equal(report.combinedBytes, report.priorBytes + report.currentBytes);
  assert.ok(report.combinedBytes < report.batchLimit);
  assert.equal(report.batchLimit, BATCH_LIMIT);

  const standing = index(report, 71, 105);
  assert.equal(standing.outcome, "recognized");
  assert.deepEqual(standing.point, { field: 11, channel: 2 });
  assert.equal(standing.failure, null);

  const added = index(report, 72, 108);
  assert.equal(added.outcome, "added");
  assert.deepEqual(added.point, { field: 11, channel: 2 });
  assert.equal(added.value, 60);
  assert.deepEqual([...new Set(added.newEvidence.map(row => row.source))], ["LateCal", "Registry"]);
  assert.ok(added.sources.some(row => row.source === "LateCal"));

  const withdrawn = index(report, 71, 135);
  assert.equal(withdrawn.outcome, "withdrawn");
  assert.equal(withdrawn.point, null);
  assert.match(withdrawn.failure ?? "", /independently verified/);
  assert.ok(withdrawn.sources.some(row => row.source === "Samples"));
  assert.ok(withdrawn.sources.some(row => row.source === "DoubtCard"));

  const unresolved = index(report, 71, 132, 8);
  assert.equal(unresolved.outcome, "unresolved");
  assert.equal(unresolved.point, null);
  assert.deepEqual([...new Set(unresolved.newEvidence.map(row => row.source))], ["DoubtCard", "Registry"]);
});

test("a previously rejected reading that gains effective calibration moves to newly confirmable", () => {
  const before = collect([...archive(), { source: "Revision", bytes: writeJournal(26, 2,
    [{ sequence: 1, rows: [reading(71, 119, 21, 2)] }]) }]);
  const after = collect([...archive(), { source: "Revision", bytes: writeJournal(26, 2, [{ sequence: 1, rows: [
    { ...water, serial: 71, version: 2, starts: 110, gain: 2, zero: 0 },
    reading(71, 119, 21, 2),
  ] }]) }]);
  const report = reconcile(before, after, 100, 130);
  const row = index(report, 71, 119);
  assert.equal(row.outcome, "added");
  assert.equal(row.failure, null);
  assert.ok(row.newEvidence.some(item => item.source === "Revision"));
});

test("identical intakes leave every reading recognized and add no new evidence", () => {
  const survey = reviewed();
  const report = reconcile(survey, survey, 100, 150);
  assert.equal(report.counts.recognized, report.readings.length);
  assert.equal(report.counts.added, 0);
  assert.ok(report.readings.every(row => row.newEvidence.length === 0));
});

test("the combined offline batch is refused past the 16 MiB allowance without touching either decision", () => {
  const prior = reviewed();
  const current = currentIntake();
  const oversized = { ...current, bytes: BATCH_LIMIT + 1 - prior.bytes };
  assert.throws(() => reconcile(prior, oversized, 100, 150), /batch allowance/);
});

test("review command reads two offline manifests and keeps the earlier verdict intact", async () => {
  const dir = await mkdtemp(join(tmpdir(), "survey-review-"));
  try {
    const priorFiles = archive();
    const priorManifest = join(dir, "prior.json");
    const currentManifest = join(dir, "current.json");
    const priorRows = [];
    for (const item of priorFiles) {
      const path = join(dir, item.source);
      await writeFile(path, item.bytes);
      priorRows.push({ source: item.source, path });
    }
    await writeFile(priorManifest, JSON.stringify(priorRows));
    const latePath = join(dir, "LateCal");
    const doubtPath = join(dir, "DoubtCard");
    await writeFile(latePath, writeJournal(27, 2, [{ sequence: 1, rows: [
      { ...water, serial: 72, version: 2, starts: 105 },
      reading(72, 108, 30, 2),
    ] }]));
    await writeFile(doubtPath, writeJournal(28, 2, [{ sequence: 1, rows: [
      { ...moved, newField: 15 },
      reading(71, 132, 5, 2, 8),
    ] }]));
    await writeFile(currentManifest, JSON.stringify([
      ...priorRows, { source: "LateCal", path: latePath }, { source: "DoubtCard", path: doubtPath },
    ]));
    const result = await execute(["review", currentManifest, priorManifest, "100", "150"]) as Reconciliation;
    assert.equal(result.counts.added, 1);
    assert.equal(result.counts.withdrawn, 2);
    assert.equal(result.counts.unresolved, 1);
    assert.equal(result.counts.recognized, 7);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
