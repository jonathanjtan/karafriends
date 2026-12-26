#!/usr/bin/env node
// Replays recorded performances through the real ScoreAccumulator and dumps the
// exact ScoreResult for each, so a scoring change can be compared against a
// corpus of real singing instead of one take and a hunch.
//
// This is the tool the offline half of the scoring work runs on (see
// docs/scoring-scorecard-proposal.md). Two uses:
//
//   1. Regression. Snapshot before a change, snapshot after, diff:
//        node scripts/replayScoring.mjs --out before.json
//        ...edit src/common/scoring.ts...
//        node scripts/replayScoring.mjs --out after.json
//        node scripts/replayScoring.mjs --diff before.json after.json
//      A refactor that shouldn't move any number can be proven not to.
//
//   2. Tuning. `--out -` prints a table instead, which is how you see whether a
//      formula change lands the bands where you meant it to across every take
//      rather than just the one you were listening to.
//
//   3. Bringing saved scores along to a new formula, which leaves them out
//      otherwise (see scoreHistoryFor). Close the app first, since it writes the
//      file from memory:
//        node scripts/replayScoring.mjs --rescore <userData>/scores.json
//      prints what each one becomes, and --out writes a copy of the file with
//      the new records added. See rescore() for how a score finds its take.
//
// Inputs are what the app already leaves lying around:
//   * PROBE_PITCH logs from `pitchProbeEnabled`, at
//     <userData>/probe-logs/probe-<date>.log (see the handoff doc for how to
//     capture them; each line carries its songId, so one log holds a session).
//   * the cached guide melody per song, in <userData>/melodies/ first, then
//     <temp>/karafriends_tmp/, both named joysound-<songId>-melody.bin. The
//     temp copy expires (macOS sweeps /var/folders by age, which is what took
//     the original 29-take corpus out); the userData mirror is the durable one.
// Both default to those locations; --logs and --melody-dir override.
//
// The compensation defaults to 105ms (config's 80 plus the ~25ms live output
// term on the dev machine) so replayed numbers match what the app scored at
// capture time. Pass --compensation to sweep it.

import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// What the app applied when these logs were captured: micLatencyCalibrationMs
// plus AudioContext.outputLatency. Not read from config on purpose, since a
// replay has to be reproducible across machines.
const DEFAULT_COMPENSATION_MS = 105;

// Below these a take isn't worth scoring: too little reference melody to judge
// against (isScoreable's own floor), or the singer barely opened their mouth.
const MIN_NOTES = 24;
const MIN_SAMPLES = 1500;

function usage(msg) {
  if (msg) console.error(`${msg}\n`);
  console.error(
    `usage:
  node scripts/replayScoring.mjs [--out <file|->] [--logs <dir|file>]
                                 [--melody-dir <dir>] [--compensation <ms>]
                                 [--song <songId>] [--decimate-hop <ms>]
  node scripts/replayScoring.mjs --rescore <scores.json> [--out <file>] [...]
  node scripts/replayScoring.mjs --diff <before.json> <after.json>`,
  );
  process.exit(1);
}

function parseArgs() {
  const argv = process.argv.slice(2);
  const out = { diff: null };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--diff") {
      out.diff = [argv[i + 1], argv[i + 2]];
      if (!out.diff[0] || !out.diff[1]) usage("--diff needs two files.");
      return out;
    }
    if (!flag.startsWith("--")) usage(`Unexpected argument ${flag}.`);
    const value = argv[++i];
    if (value === undefined) usage(`${flag} needs a value.`);
    out[flag.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = value;
  }
  return out;
}

// Compile the real scoring code rather than reimplementing it: a
// reimplementation drifts, and then the replay is measuring the wrong thing.
// Same approach as scripts/measureMicLatency.mjs.
function compileScoring(sourceDir = path.join(REPO, "src/common")) {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "karafriends_replay"));
  execFileSync(
    "corepack",
    [
      "yarn",
      "tsc",
      "--ignoreConfig",
      "--types",
      "node",
      path.join(sourceDir, "scoring.ts"),
      path.join(sourceDir, "scoringData.ts"),
      "--outDir",
      outDir,
      "--module",
      "esnext",
      "--target",
      "es2022",
      "--moduleResolution",
      "bundler",
      "--skipLibCheck",
    ],
    { cwd: REPO, stdio: "pipe" },
  );
  // Emitted as .mjs, not .js: the temp dir has no package.json, so Node reads a
  // .js there as CommonJS, and the scoring <-> scoringData import cycle then
  // trips the require(esm) cycle guard (ERR_REQUIRE_CYCLE_MODULE on Node 24).
  // The rewrite is because tsc emits extensionless relative specifiers, which
  // Node's ESM loader rejects.
  for (const file of fs.readdirSync(outDir)) {
    if (!file.endsWith(".js")) continue;
    const p = path.join(outDir, file);
    fs.writeFileSync(
      p.replace(/\.js$/, ".mjs"),
      fs
        .readFileSync(p, "utf8")
        .replace(/from "\.\/([^".]+)"/g, 'from "./$1.mjs"'),
    );
    fs.rmSync(p);
  }
  return outDir;
}

// The scoring code as it was while `version` was current, from the git history:
// the last commit before the one that replaced it.
async function loadOldScoring(version) {
  const git = (...gitArgs) =>
    execFileSync("git", gitArgs, { cwd: REPO, encoding: "utf8" });
  const [replacedBy] = git(
    "log",
    "--format=%H",
    `-SSCORING_FORMULA_VERSION = ${version};`,
    "--",
    "src/common/scoring.ts",
  ).split("\n");
  const sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), "karafriends_old"));
  for (const file of ["scoring.ts", "scoringData.ts"]) {
    fs.writeFileSync(
      path.join(sourceDir, file),
      git("show", `${replacedBy}^:src/common/${file}`),
    );
  }
  const compiled = compileScoring(sourceDir);
  const scoring = await import(path.join(compiled, "scoring.mjs"));
  fs.rmSync(sourceDir, { recursive: true, force: true });
  fs.rmSync(compiled, { recursive: true, force: true });
  if (scoring.SCORING_FORMULA_VERSION !== version) {
    throw new Error(`Could not find formula ${version} in the git history.`);
  }
  return scoring;
}

function defaultLogDir() {
  const home = os.homedir();
  if (process.platform === "darwin") {
    return path.join(
      home,
      "Library/Application Support/karafriends/probe-logs",
    );
  }
  if (process.platform === "win32") {
    return path.join(
      process.env.APPDATA || path.join(home, "AppData/Roaming"),
      "karafriends/probe-logs",
    );
  }
  return path.join(home, ".config/karafriends/probe-logs");
}

// Searched in order, so an expired temp copy falls through to the mirror.
function defaultMelodyDirs() {
  // The packaged app and `run-dev` keep separate userData dirs (the dev one is
  // named after the Electron executable), so a melody extracted under run-dev
  // does not land beside the probe logs a packaged party wrote. Search both.
  const userData = path.dirname(defaultLogDir());
  const devUserData = path.join(path.dirname(userData), "Electron");
  return [
    path.join(userData, "melodies"),
    path.join(devUserData, "melodies"),
    path.join(fs.realpathSync(os.tmpdir()), "karafriends_tmp"),
  ];
}

function findMelody(dirs, songId) {
  for (const dir of dirs) {
    const candidate = path.join(dir, `joysound-${songId}-melody.bin`);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

// Every PROBE_PITCH line across every log, keyed "<log stem>/<songId>" so the
// same song sung twice on different nights stays two takes. Both the tagged
// and the older untagged line formats are accepted; untagged lines can't be
// attributed to a song, so they're skipped rather than guessed at.
function readTakes(logTarget) {
  const files = fs.statSync(logTarget).isDirectory()
    ? fs
        .readdirSync(logTarget)
        .filter((f) => f.endsWith(".log"))
        .map((f) => path.join(logTarget, f))
    : [logTarget];

  const takes = new Map();
  // Sing the same song twice in one night and the video clock restarts, which
  // is the only marker in the log that one take ended and another began. Without
  // this the two share a key and their samples concatenate into a single
  // impossible take, 31k samples covering 26s..246s twice over, which
  // scores, and scores wrongly, rather than failing.
  const RESTART_GAP_SECS = 5;
  const lastTime = new Map();
  const takeIndex = new Map();

  for (const file of files) {
    const stem = path.basename(file).replace(/\.log$/, "");
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      const m = line.match(
        /PROBE_PITCH ([\w-]+) (-?[\d.]+) (-?[\d.]+) (-?\d+)/,
      );
      if (!m) continue;
      const [, songId, t, midi, shift] = m;
      const seen = `${stem}/${songId}`;
      const time = parseFloat(t);
      const previous = lastTime.get(seen);
      let index = takeIndex.get(seen) ?? 0;
      if (previous !== undefined && time < previous - RESTART_GAP_SECS) {
        takeIndex.set(seen, ++index);
      }
      lastTime.set(seen, time);
      // The first take keeps the bare key so snapshots taken before this
      // existed still diff against new ones.
      const key = index === 0 ? seen : `${seen}#${index + 1}`;
      let take = takes.get(key);
      if (take === undefined) {
        take = { songId, samples: [] };
        takes.set(key, take);
      }
      take.samples.push({
        t: parseFloat(t),
        midi: parseFloat(midi),
        shift: parseInt(shift, 10),
      });
    }
  }
  for (const take of takes.values()) take.samples.sort((a, b) => a.t - b.t);
  return takes;
}

// Thins a take's readings until consecutive ones are at least `hopMs` apart,
// so a capture taken at the 10ms hop can be scored as if it had been taken at
// the old 25ms one.
//
// This exists to separate a scoring change from a *sampling* change. The
// accumulator still buckets to 25ms slots and keeps the reading closest to the
// reference note in each; at a 10ms hop a slot holds ~2.5 candidates instead of
// one, so it is picking the best of several noisy estimates rather than
// accepting the only one. That is a free lift on the pitch axis that nobody
// sang for, and the only way to size it is to score one take both ways, on
// identical singing at two densities. Decimation only runs dense -> sparse:
// readings that were never captured cannot be invented, which is why the
// pre-existing corpus (median gap 24.4ms) can't answer this on its own.
//
// Two details this has to get right, both of which silently halve the retained
// rate if you reach for the obvious "keep it if it's `hop` after the last one":
//
//   * Snap to a fixed grid, don't chain off the last kept sample. Timestamps
//     jitter, so a reading 24.8ms after its predecessor fails a `>= 25ms` test
//     and the next kept one lands at ~50ms. That aliases a 25ms request into a
//     50ms capture, which is what dropped a corpus take from 83.7/A to
//     69.7/B on the first version of this function.
//   * Keep a poll's whole cluster. Every open mic contributes a reading at
//     essentially the same instant, and the old framing gave each mic its own
//     reading per poll. Readings within CLUSTER_SECS are one poll, not
//     successive samples to be thinned against each other.
//
// Caveat: PROBE_PITCH lines carry no mic index, so the cluster is inferred from
// timing. Sound for a solo take; read a duet's number as approximate.
const CLUSTER_SECS = 0.002;

function decimate(samples, hopMs) {
  const hop = hopMs / 1000;
  const kept = [];
  let currentBucket = null;
  let pollStart = -Infinity;
  for (const s of samples) {
    if (s.t - pollStart < CLUSTER_SECS) {
      kept.push(s); // another mic in the poll already emitted
      continue;
    }
    const bucket = Math.floor(s.t / hop);
    if (bucket === currentBucket) continue;
    currentBucket = bucket;
    pollStart = s.t;
    kept.push(s);
  }
  return kept;
}

// songId -> display name, so a table is readable. Best-effort: the mirror only
// covers what the app has actually played.
function readSongNames() {
  const dir = path.dirname(defaultLogDir());
  const names = new Map();
  try {
    const raw = JSON.parse(
      fs.readFileSync(path.join(dir, "song-history.json"), "utf8"),
    );
    const items = Array.isArray(raw)
      ? raw
      : raw.songHistory || Object.values(raw)[0] || [];
    for (const item of items) {
      const song = item.song || item;
      if (song && song.songId) names.set(String(song.songId), song.name);
    }
  } catch {
    // No mirror yet, or an unreadable one. Names are cosmetic.
  }
  return names;
}

function diff(beforePath, afterPath) {
  const before = JSON.parse(fs.readFileSync(beforePath, "utf8"));
  const after = JSON.parse(fs.readFileSync(afterPath, "utf8"));
  const keys = [
    ...new Set([...Object.keys(before), ...Object.keys(after)]),
  ].sort();
  let changed = 0;
  for (const key of keys) {
    const a = JSON.stringify(before[key]);
    const b = JSON.stringify(after[key]);
    if (a === b) continue;
    changed++;
    console.log(`DIFF ${key}\n  before ${a}\n  after  ${b}`);
  }
  console.log(
    changed === 0
      ? `IDENTICAL across ${keys.length} takes`
      : `${changed} of ${keys.length} takes differ`,
  );
  // Non-zero on any change, so this can gate a refactor that must not move a
  // number. A deliberate formula change is expected to "fail" here.
  process.exit(changed === 0 ? 0 : 1);
}

// How far the old formula's reading of a take may be from the saved one and
// still be the same take. The log rounds times and pitches, which moves the
// odd sample into the next slot. A song has far fewer held notes than notes, so
// one slot weighs more on the long tone.
const SAME_PITCH = 0.01;
const SAME_LONG_TONE = 0.03;

// Works out what each saved score would be on the current formula, from the
// recording of the take it was given for.
//
// The log says which song a take was, and on which day, but not when or who
// sang it, so the take is recognised by its reading: the old formula, at the
// compensation saved with the score, has to give the saved pitch and long tone
// again. That also leaves out a take whose recording isn't complete, and one
// that was scrubbed through, where the old code scored only a part of it.
//
// The old records stay in the file. A new one keeps the singer, song and time
// of the score it comes from.
async function rescore(scoresPath, takes, scoreTake) {
  const file = JSON.parse(fs.readFileSync(scoresPath, "utf8"));
  const current = file.scores.filter(
    (r) => r.formulaVersion === SCORING_FORMULA_VERSION,
  );
  const same = (a, b) =>
    a.songType === b.songType &&
    a.songId === b.songId &&
    a.timestamp === b.timestamp;
  const oldScoring = new Map();
  const melodies = new Map();
  const used = new Set();
  const scores = [];
  const left = {};
  const misses = [];
  const leave = (reason) => (left[reason] = (left[reason] ?? 0) + 1);

  for (const record of file.scores) {
    scores.push(record);
    if (record.formulaVersion === SCORING_FORMULA_VERSION) continue;
    if (current.some((r) => same(r, record))) {
      leave("already on the current formula");
      continue;
    }
    if (record.songType !== "JoysoundQueueItem") {
      leave("a DAM song, which has no saved melody");
      continue;
    }
    // The log is named by the UTC day it was written on.
    const day = new Date(record.timestamp).toISOString().slice(0, 10);
    const candidates = [...takes].filter(
      ([key, take]) =>
        take.songId === record.songId && key.startsWith(`probe-${day}/`),
    );
    if (candidates.length === 0) {
      leave("no recording");
      continue;
    }
    if (!melodies.has(record.songId)) {
      melodies.set(record.songId, readMelody(record.songId));
    }
    const melody = melodies.get(record.songId);
    if (melody === null) {
      leave("no cached melody");
      continue;
    }
    if (!oldScoring.has(record.formulaVersion)) {
      oldScoring.set(
        record.formulaVersion,
        await loadOldScoring(record.formulaVersion),
      );
    }
    const old = oldScoring.get(record.formulaVersion);
    // How far the old formula's reading of a take is from the saved one.
    const compare = ([key, take]) => {
      const placement = old.placeSamples(
        melody.notes,
        take.samples.map((s) => ({
          timeSecs: s.t,
          midiNumber: s.midi,
          pitchShiftSemis: s.shift,
          rms: null,
        })),
        record.compensationMs,
      );
      const longTone = old.longToneScore(melody.notes, placement).score;
      const pitchOff = Math.abs(
        old.pitchScore(melody.notes, placement) - record.pitch,
      );
      const longToneOff =
        longTone === null && record.longTone === null
          ? 0
          : longTone === null || record.longTone === null
            ? Infinity
            : Math.abs(longTone - record.longTone);
      return { key, take, pitchOff, longToneOff };
    };
    const [closest] = candidates
      .filter(([key]) => !used.has(key))
      .map(compare)
      .sort((a, b) => a.pitchOff - b.pitchOff);
    if (
      closest === undefined ||
      closest.pitchOff > SAME_PITCH ||
      closest.longToneOff > SAME_LONG_TONE
    ) {
      leave("no recording that gives the same reading");
      misses.push(
        closest === undefined
          ? "none left"
          : `${closest.pitchOff.toFixed(3)}/${closest.longToneOff.toFixed(3)}`,
      );
      continue;
    }
    used.add(closest.key);
    const result = scoreTake(closest.take, melody);
    if (result === null || result.notesAttempted === 0) {
      leave("no score on the current formula");
      continue;
    }
    scores.push({
      ...record,
      display: result.display,
      band: result.band,
      overall: result.overall,
      pitch: result.pitch,
      longTone: result.longTone,
      timing: result.timing,
      compensationMs: result.compensationMs,
      formulaVersion: SCORING_FORMULA_VERSION,
    });
    console.log(
      `v${record.formulaVersion} ${record.display.toFixed(1).padStart(5)} ${record.band.padEnd(3)} -> ${result.display.toFixed(1).padStart(5)} ${result.band.padEnd(3)}  ${day}  ${record.songName}`,
    );
  }

  console.log(
    `\n${scores.length - file.scores.length} of ${file.scores.length} saved scores worked out again`,
  );
  for (const [reason, count] of Object.entries(left)) {
    console.log(`  ${count} left: ${reason}`);
  }
  if (misses.length > 0) {
    console.log(`  pitch/long tone were off by: ${misses.join(", ")}`);
  }
  return { ...file, scores };
}

const args = parseArgs();
if (args.diff) diff(args.diff[0], args.diff[1]);

const logTarget = args.logs || defaultLogDir();
const melodyDirs = args.melodyDir ? [args.melodyDir] : defaultMelodyDirs();
const compensationMs =
  args.compensation === undefined
    ? DEFAULT_COMPENSATION_MS
    : parseFloat(args.compensation);

if (!fs.existsSync(logTarget)) {
  console.error(
    `No probe logs at ${logTarget}. Capture a take with pitchProbeEnabled first (see docs/scoring-tuning-handoff.md), or pass --logs.`,
  );
  process.exit(1);
}
if (!melodyDirs.some((dir) => fs.existsSync(dir))) {
  console.error(
    `No melody cache in any of:\n  ${melodyDirs.join("\n  ")}\nMelodies are written when a JOYSOUND song downloads; the userData copy is the durable one. Pass --melody-dir to point elsewhere.`,
  );
  process.exit(1);
}

const outDir = compileScoring();
const {
  SCORING_FORMULA_VERSION,
  ScoreAccumulator,
  isScoreable,
  timingConfidence,
} = await import(path.join(outDir, "scoring.mjs"));
const { parseScoringData } = await import(path.join(outDir, "scoringData.mjs"));

// Null when the song's melody isn't cached.
function readMelody(songId) {
  const melodyPath = findMelody(melodyDirs, songId);
  return melodyPath === null
    ? null
    : parseScoringData([...fs.readFileSync(melodyPath)]);
}

function scoreSamples({ notes, lyricsIntervals }, samples) {
  const accumulator = new ScoreAccumulator(
    notes,
    lyricsIntervals,
    compensationMs,
  );
  for (const s of samples) {
    accumulator.addSample(s.t, s.midi, s.shift);
  }
  return accumulator.finalize();
}

const takes = readTakes(logTarget);

if (args.rescore) {
  const rescored = await rescore(args.rescore, takes, (take, melody) =>
    scoreSamples(melody, take.samples),
  );
  fs.rmSync(outDir, { recursive: true, force: true });
  if (args.out) fs.writeFileSync(args.out, JSON.stringify(rescored));
  process.exit(0);
}

const names = readSongNames();
const results = {};
const rows = [];
const skipped = [];

for (const [key, take] of [...takes.entries()].sort()) {
  if (args.song !== undefined && take.songId !== args.song) continue;

  const melody = readMelody(take.songId);
  if (melody === null) {
    skipped.push(`${key}: no cached melody`);
    continue;
  }
  if (take.samples.length < MIN_SAMPLES) {
    skipped.push(`${key}: only ${take.samples.length} samples`);
    continue;
  }

  const { notes } = melody;
  if (notes.length < MIN_NOTES || !isScoreable(notes)) {
    skipped.push(`${key}: ${notes.length} reference notes`);
    continue;
  }

  // Gated on the captured count above, not this one, so that a decimated run
  // and a full one select the same takes and stay diffable.
  const samples =
    args.decimateHop === undefined
      ? take.samples
      : decimate(take.samples, Number(args.decimateHop));
  const result = scoreSamples(melody, samples);
  if (result === null) {
    skipped.push(`${key}: not scoreable`);
    continue;
  }

  // Rounded so a diff reports real behaviour changes rather than float noise
  // from a reordered summation.
  const round = (n) => +n.toFixed(9);
  results[key] = {
    name: names.get(take.songId) || take.songId,
    display: round(result.display),
    overall: round(result.overall),
    band: result.band,
    pitch: round(result.pitch),
    longTone: result.longTone === null ? null : round(result.longTone),
    timing: result.timing === null ? null : round(result.timing),
    // How many onsets that timing reading rests on, and how much of it the
    // headline therefore took. Timing is the axis whose sample size varies
    // wildly by song, 1 to 40 across the corpus, and a reading from a
    // handful is biased high, so the count is what tells you whether a timing
    // number means anything.
    timingCount: result.timingCount,
    timingConfidence: round(timingConfidence(result.timingCount)),
    coverage: round(result.coverage),
    notesAttempted: result.notesAttempted,
    notesTotal: result.notesTotal,
    compensationMs: result.compensationMs,
    buckets: result.buckets.map((b) => (b === null ? null : round(b))),
  };
  rows.push({ key, ...results[key], samples: samples.length });
}

fs.rmSync(outDir, { recursive: true, force: true });

if (rows.length === 0) {
  console.error(
    `Nothing to score. Skipped ${skipped.length}:\n  ${skipped.join("\n  ")}`,
  );
  process.exit(1);
}

if (args.out && args.out !== "-") {
  fs.writeFileSync(args.out, JSON.stringify(results, null, 1));
  console.log(`Wrote ${rows.length} takes to ${args.out}`);
} else {
  const pad = (s, n) => String(s).slice(0, n).padEnd(n);
  const num = (n, w, d = 1) => n.toFixed(d).padStart(w);
  console.log(
    `${pad("take", 22)} ${pad("song", 24)} ${"score".padStart(6)} ${"band".padStart(4)} ${"pitch".padStart(6)} ${"long".padStart(6)} ${"time".padStart(6)} ${"cover".padStart(6)} ${"fit".padStart(5)}`,
  );
  for (const r of rows.sort((a, b) => a.display - b.display)) {
    console.log(
      `${pad(r.key, 22)} ${pad(r.name, 24)} ${num(r.display, 6)} ${r.band.padStart(4)} ${num(r.pitch * 100, 6)} ${r.longTone === null ? "     -" : num(r.longTone * 100, 6)} ${r.timing === null ? "     -" : num(r.timing * 100, 6)} ${num(r.coverage * 100, 6)} ${num(r.compensationMs, 5, 0)}`,
    );
  }
  const bands = {};
  for (const r of rows) bands[r.band] = (bands[r.band] || 0) + 1;
  const overalls = rows.map((r) => r.display).sort((a, b) => a - b);
  const fits = rows.map((r) => r.compensationMs).sort((a, b) => a - b);
  console.log(
    `\nn=${rows.length} seeded ${compensationMs}ms, fitted ${fits[0]}-${fits[fits.length - 1]} (median ${fits[Math.floor(fits.length / 2)]}) · ${overalls[0].toFixed(1)}-${overalls[overalls.length - 1].toFixed(1)} · mean ${(overalls.reduce((a, b) => a + b, 0) / overalls.length).toFixed(1)} · ${Object.entries(
      bands,
    )
      .map(([b, c]) => `${b}:${c}`)
      .join(" ")}`,
  );
}

if (skipped.length > 0) {
  console.log(`\nSkipped ${skipped.length}:\n  ${skipped.join("\n  ")}`);
}
