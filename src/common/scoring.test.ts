import { strict as assert } from "assert";
// Only importable with the prefix, which this tslint does not know.
import { test } from "node:test"; // tslint:disable-line:no-implicit-dependencies

import { ScoreAccumulator, timingScore } from "./scoring.ts";
import type { ScoringNote } from "./scoringData.ts";

const HOP_SECS = 0.01;

// 60 notes of 0.4s, each after a 0.4s rest, from 10s in.
const NOTES: ScoringNote[] = Array.from({ length: 60 }, (_, i) => ({
  startTime: 10 + i * 0.8,
  endTime: 10.4 + i * 0.8,
  midiNumber: 60 + (i % 5),
}));

interface Singing {
  // Seconds from each note's start to its attack, given the note's index.
  attack?: (index: number) => number;
  // How much of each note is sung, from the attack.
  fraction?: number;
}

function sing({ attack = () => 0, fraction = 1 }: Singing = {}) {
  return NOTES.flatMap((note, i) => {
    const start = note.startTime + attack(i);
    const length = (note.endTime - start) * fraction;
    const count = Math.max(1, Math.round(length / HOP_SECS));
    return Array.from({ length: count }, (_, k) => ({
      timeSecs: start + k * HOP_SECS,
      midiNumber: note.midiNumber,
      pitchShiftSemis: 0,
      rms: null,
    }));
  });
}

function accumulate(
  singing: Singing = {},
  fromSecs = 0,
  accumulator = new ScoreAccumulator(NOTES, []),
) {
  for (const sample of sing(singing)) {
    if (sample.timeSecs < fromSecs) continue;
    accumulator.addSample(sample.timeSecs, sample.midiNumber, 0);
  }
  return accumulator;
}

test("one reading on pitch doesn't earn a whole note", () => {
  const blips = accumulate({ fraction: 0 }).finalize();
  assert.ok(blips !== null && blips.pitch < 0.2, `pitch ${blips?.pitch}`);
  assert.equal(blips.band, "D");
});

test("a note heard for more than half its length is scored in full", () => {
  const full = accumulate().finalize();
  const most = accumulate({ fraction: 0.6 }).finalize();
  assert.ok(full !== null && full.pitch > 0.99, `pitch ${full?.pitch}`);
  assert.ok(most !== null && most.pitch > 0.99, `pitch ${most?.pitch}`);
});

test("early attacks are timed like late ones", () => {
  for (const offset of [-0.06, 0.06]) {
    const timing = timingScore(NOTES, sing({ attack: () => offset }), 0);
    assert.equal(timing.count, NOTES.length);
    assert.ok(Math.abs((timing.medianMs ?? 0) - offset * 1000) < 1);
    assert.equal(timing.score, 1);
  }
});

test("the early half of ragged attacks counts towards their spread", () => {
  // Evenly spread over -80..+80ms, whose quartiles are 80ms apart.
  const attack = (i: number) => (((i * 7) % 60) / 59 - 0.5) * 0.16;
  const timing = timingScore(NOTES, sing({ attack }), 0);
  assert.equal(timing.count, NOTES.length);
  assert.ok(Math.abs((timing.spreadMs ?? 0) - 80) < 5, `${timing.spreadMs}ms`);
});

test("a phrase that runs on into the next note gives it no attack", () => {
  const held = NOTES.flatMap((note) =>
    Array.from({ length: 80 }, (_, k) => ({
      timeSecs: note.startTime + k * HOP_SECS,
      midiNumber: note.midiNumber,
      pitchShiftSemis: 0,
      rms: null,
    })),
  );
  // Only the first note comes out of silence.
  assert.equal(timingScore(NOTES, held, 0).count, 1);
});

test("a take that skipped part of the song has no score", () => {
  const accumulator = accumulate();
  accumulator.seek(20, 40);
  accumulate({}, 40, accumulator);
  assert.equal(accumulator.finalize(), null);
});

test("dragging the scrubber slowly counts as skipping", () => {
  const accumulator = accumulate();
  for (let t = 20; t < 40; t += 0.5) accumulator.seek(t, t + 0.5);
  accumulate({}, 40, accumulator);
  assert.equal(accumulator.finalize(), null);
});

test("going back to the start, or skipping the intro, still scores", () => {
  for (const [from, to] of [
    [30, 0],
    [1, 9],
  ]) {
    const accumulator = new ScoreAccumulator(NOTES, []);
    // Skipping first, so that this take has something to recover from.
    accumulator.seek(5, 25);
    accumulator.seek(from, to);
    accumulate({}, to, accumulator);
    assert.equal(accumulator.finalize()?.band, "SSS");
  }
});

test("a stream stepping over a stall keeps the take", () => {
  const accumulator = accumulate({}, 0);
  const before = accumulator.finalize();
  accumulator.seek(30, 30.1);
  assert.deepEqual(accumulator.finalize(), before);
});
