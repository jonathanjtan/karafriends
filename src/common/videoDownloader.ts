import { ChildProcess } from "child_process";
import { app } from "electron"; // tslint:disable-line:no-implicit-dependencies
import fs from "fs";
import path from "path";
import process from "process";

import invariant from "ts-invariant";

import { isCaptionCode } from "./captionCode";
import { spawn } from "./childProcesses";
import karafriendsConfig from "./config";

import {
  DownloadQueueItem,
  JoysoundQueueItem,
  QueueSongResult,
  UserIdentity,
} from "../main/graphql";
import { JoysoundAPI, JoysoundSongRawData } from "../main/joysoundApi";
import {
  ensureJoysoundGuideMelody,
  getJoysoundScoringData,
} from "../main/joysoundMelody";

import { DOWNLOAD_FAILED, DOWNLOAD_NOT_RUNNING } from "./downloadProgress";
import { GuideMelodyNote, parseScoringData } from "./guideMelody";

import { decodeJoysoundBase64Field, getSongDuration } from "./joysoundParser";
import { joysoundVideoFilename } from "./joysoundVideo";
import { writeFileAtomic } from "./persistedFile";
import { toArrayBuffer } from "./toArrayBuffer";

export const TEMP_FOLDER: string = `${app.getPath("temp")}/karafriends_tmp`;

export const extraResourcesPath: string =
  process.env.NODE_ENV === "development"
    ? `${app.getAppPath()}/../../../extraResources/`
    : `${process.resourcesPath}/extraResources/`;

interface ResourcePaths {
  // Path to the directory containing the ffmpeg executable
  ffmpeg: string;
  // Path to the ytdlp executable
  ytdlp: string;
}

interface JoysoundVideoData {
  songId: string;
  songDuration: number;
  songPlaytime: number;
  videoPlaytime: number;
  oggBuffer: Buffer;
}

const linuxResourcePaths: ResourcePaths = {
  ffmpeg: `${extraResourcesPath}ffmpeg/linux/ffmpeg`,
  ytdlp: `${extraResourcesPath}/ytdlp/yt-dlp`,
};

const macosResourcePaths: ResourcePaths = {
  ffmpeg: `${extraResourcesPath}ffmpeg/macos/ffmpeg`,
  ytdlp: `${extraResourcesPath}ytdlp/yt-dlp_macos`,
};

const winResourcePaths: ResourcePaths = {
  ffmpeg: `${extraResourcesPath}ffmpeg/win/ffmpeg.exe`,
  ytdlp: `${extraResourcesPath}ytdlp/yt-dlp.exe`,
};

export const resourcePaths: ResourcePaths =
  process.platform === "win32"
    ? winResourcePaths
    : process.platform === "darwin"
      ? macosResourcePaths
      : linuxResourcePaths;

// For every yt-dlp run. A config file someone keeps for their own yt-dlp use can
// make it skip a video it has had before, or keep only the audio.
const YTDLP_BASE_ARGS = ["--ignore-config"];

// Extra yt-dlp args pointing at a Netscape-format cookies.txt with
// youtube.com cookies, letting yt-dlp download age-restricted or
// bot-checked videos. Uses config.yaml's youtubeCookiesPath, falling back
// to a youtube-cookies.txt dropped next to config.yaml. Resolved on every
// spawn so a cookies file added (or refreshed) while the app is running is
// picked up without a restart. Note yt-dlp rewrites the file on exit with
// any cookies YouTube rotated, so it must stay writable.
function youtubeCookieArgs(): string[] {
  const configuredPath = karafriendsConfig.youtubeCookiesPath;
  const cookiesPath =
    configuredPath || path.join(app.getPath("userData"), "youtube-cookies.txt");

  if (fs.existsSync(cookiesPath)) {
    return ["--cookies", cookiesPath];
  }

  if (configuredPath) {
    console.warn(
      `youtubeCookiesPath is set but ${cookiesPath} does not exist; downloading without cookies`,
    );
  }

  return [];
}

// yt-dlp only enables the "deno" JS runtime by default. With no runtime at all
// it can't run YouTube's player JS, so it falls back to clients YouTube
// bot-walls (android_vr) and warns that JS-less extraction is deprecated.
// Electron's own binary runs as plain Node when ELECTRON_RUN_AS_NODE is set
// (youtubeSpawnEnv does that for the runtime yt-dlp spawns), so yt-dlp can be
// pointed at it instead of shipping a separate runtime. If it isn't usable,
// yt-dlp just warns and carries on as it does without a runtime at all.
function youtubeJsRuntimeArgs(): string[] {
  return ["--js-runtimes", `node:${process.execPath}`];
}

// yt-dlp records a live stream until it ends, and some never do. That would hold
// the singer's place in the queue and fill the disk. It exits with 101 instead.
const YOUTUBE_NO_LIVE_ARGS = ["--break-match-filters", "!is_live"];

// Shared env for every yt-dlp spawn.
function youtubeSpawnEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  // Don't need a proxy to download from YouTube
  delete env.http_proxy;
  // Makes process.execPath behave as plain Node for the JS runtime yt-dlp
  // spawns as its own child (it inherits this env).
  env.ELECTRON_RUN_AS_NODE = "1";

  return env;
}

interface YoutubeDownloadFailure extends Error {
  rateLimited?: boolean;
}

// Delay before retrying a failed (but not rate-limited) YouTube download, so
// a struggling YouTube isn't hit again immediately.
const YOUTUBE_RETRY_BACKOFF_MS = 5000;

// YouTube answers a rate-limited/bot-walled extraction the same way regardless
// of retry count, so an immediate retry can't succeed. It only spends more of
// the quota that caused the wall. Detect those and skip the retry.
function isYoutubeRateLimited(log: string): boolean {
  return (
    log.includes("Sign in to confirm you") ||
    log.includes("HTTP Error 429") ||
    log.includes("Too Many Requests")
  );
}

// For cleaning up where a throw would do more harm than a leftover file: it
// would fail the queue mutation, or exit the app from a child process event.
// Windows refuses to delete a file that another process still has open.
function removeTempFile(filename: string): void {
  try {
    fs.rmSync(filename, { force: true });
  } catch (e) {
    console.error(`Failed removing ${filename}`, e);
  }
}

// Deletes what an interrupted download of `basename` left behind. The dot
// keeps song 1234 from matching song 12345's files, or its own other videos.
function deleteTempFiles(basename: string): void {
  for (const filename of fs.readdirSync(TEMP_FOLDER)) {
    if (filename.startsWith(`${basename}.`)) {
      // readdirSync returns basenames, and unlinking those directly would
      // resolve against cwd instead of clearing the stale temp files.
      removeTempFile(`${TEMP_FOLDER}/${filename}`);
    }
  }
}

// Sends a child's stdout and stderr to one log file and to the app's own output.
// Piping both the plain way ends the log when the first of them ends, and
// whatever the other still has is then a write after end. That, like a full
// disk, is an "error" event on the log, which exits the app unless something
// listens for it.
function pipeToLog(child: ChildProcess, logStream: fs.WriteStream): void {
  logStream.on("error", (e) => console.error("Failed writing a log file", e));
  child.stdout?.pipe(logStream, { end: false });
  child.stderr?.pipe(logStream, { end: false });
  // Not piped: once nothing reads the app's output any more, a pipe into it
  // stops for good, and the child hangs because nobody takes the rest.
  child.stdout?.on("data", (data) => process.stdout.write(data));
  child.stderr?.on("data", (data) => process.stderr.write(data));
  child.on("close", () => logStream.end());
}

const STALL_CHECK_INTERVAL_MS = 10 * 1000;
const STALL_CHECKS = 6;

// Ends an ffmpeg download whose file has stopped growing for a minute. After the
// laptop slept, the WiFi changed or the proxy hung, a connection can be dead
// without being closed, and ffmpeg waits for it forever. Its own -rw_timeout
// doesn't help: it keeps what it has and exits 0. ffmpeg writes 256 KB at a
// time, so this leaves alone anything faster than about 5 KB/s.
function killWhenStalled(ffmpeg: ChildProcess, filename: string): void {
  let lastSize = 0;
  let unchanged = 0;

  // Counts checks rather than time, which also passes while the laptop sleeps.
  const timer = setInterval(() => {
    let size = 0;
    try {
      size = fs.statSync(filename).size;
    } catch {
      // ffmpeg creates the file once it has read the start of the video.
    }

    unchanged = size === lastSize ? unchanged + 1 : 0;
    lastSize = size;

    if (unchanged >= STALL_CHECKS) {
      console.error(`The download of ${filename} has stalled, stopping it`);
      ffmpeg.kill("SIGKILL");
    }
  }, STALL_CHECK_INTERVAL_MS);

  ffmpeg.on("exit", () => clearInterval(timer));
  ffmpeg.on("error", () => clearInterval(timer));
}

function handleFFmpegDownloadLog(
  log: string,
  songFrames: number,
  downloadQueueItem: DownloadQueueItem,
): void {
  const frameMatchData = log.match(/frame=\s*(\d+)\s*/);

  if (frameMatchData) {
    const rawProgress = parseInt(frameMatchData[1], 10) / songFrames;
    const progress = Math.min(rawProgress, 1.0);

    downloadQueueItem.progress = Math.max(downloadQueueItem.progress, progress);
  }
}

function handleYoutubeDownloadLog(
  log: string,
  downloadQueueItem: DownloadQueueItem,
): void {
  const matchData = log.match(/\[download\]\s*(\d+\.\d)%/);

  if (matchData) {
    const progress = Math.min(parseFloat(matchData[1]) / 100.0, 1.0);

    downloadQueueItem.progress = Math.max(downloadQueueItem.progress, progress);
  }
}

function isVideoCurrentlyDownloading(
  filename: string,
  downloadQueue: DownloadQueueItem[],
  downloadType: number,
  songId: string,
  suffix: string | null = null,
): boolean {
  if (!fs.existsSync(filename)) {
    return false;
  }

  const prevDownloadQueueItem = downloadQueue.find(
    (item) =>
      item.downloadType === downloadType &&
      item.songId === songId &&
      item.suffix === suffix,
  );

  return Boolean(prevDownloadQueueItem);
}

// Downloads that failed, by downloadKey. A finished download and a failed one
// both leave no entry in the download queue, so without this the phone tells
// whoever asked for the song that it was added. Asking for the same download
// again clears it.
const failedDownloads = new Set<string>();

// JOYSOUND songs whose YouTube video failed, so that they are downloading with
// the default video instead. The phone still asks after the video it picked.
const defaultVideoFallbacks = new Set<string>();

function downloadKey(
  downloadType: number,
  songId: string,
  suffix: string | null,
): string {
  return `${downloadType}:${songId}:${suffix ?? ""}`;
}

export function getVideoDownloadProgress(
  downloadQueue: DownloadQueueItem[],
  downloadType: number,
  songId: string,
  suffix: string | null = null,
): number {
  // The song page sends "" for no video.
  const wantedSuffix = suffix || null;
  const downloadQueueItem = downloadQueue.find(
    (item) =>
      item.downloadType === downloadType &&
      item.songId === songId &&
      item.suffix === wantedSuffix,
  );

  if (downloadQueueItem) {
    return downloadQueueItem.progress;
  }

  const key = downloadKey(downloadType, songId, wantedSuffix);
  if (failedDownloads.has(key)) return DOWNLOAD_FAILED;
  if (defaultVideoFallbacks.has(key)) {
    return getVideoDownloadProgress(downloadQueue, downloadType, songId);
  }

  return DOWNLOAD_NOT_RUNNING;
}

function removeVideoDownloadFromQueue(
  downloadQueue: DownloadQueueItem[],
  downloadQueueItem: DownloadQueueItem,
): void {
  const index = downloadQueue.indexOf(downloadQueueItem);
  if (index !== -1) {
    downloadQueue.splice(index, 1);
  }
}

function isSameDownload(a: DownloadQueueItem, b: DownloadQueueItem): boolean {
  return (
    a.downloadType === b.downloadType &&
    a.songId === b.songId &&
    a.suffix === b.suffix
  );
}

function isSamePerson(a: UserIdentity, b: UserIdentity): boolean {
  return a.personId && b.personId
    ? a.personId === b.personId
    : a.deviceId === b.deviceId;
}

// What to do for each request that asked for a song someone else was already
// downloading. The requests are in the download queue too, so they count
// towards their singer's song limit.
const waitingDownloads = new WeakMap<
  DownloadQueueItem,
  (succeeded: boolean) => void
>();

// Call when the download is already running. A second press by the same person
// does nothing.
function waitForDownload(
  downloadQueue: DownloadQueueItem[],
  downloadQueueItem: DownloadQueueItem,
  onDone: (succeeded: boolean) => void,
): void {
  if (
    downloadQueue.some(
      (item) =>
        isSameDownload(item, downloadQueueItem) &&
        isSamePerson(item.userIdentity, downloadQueueItem.userIdentity),
    )
  ) {
    console.info(`${downloadQueueItem.songId} is already downloading`);
    return;
  }

  waitingDownloads.set(downloadQueueItem, onDone);
  downloadQueue.push(downloadQueueItem);
}

function finishWaitingDownloads(
  downloadQueue: DownloadQueueItem[],
  finished: DownloadQueueItem,
  succeeded: boolean,
): void {
  const waiting = downloadQueue.filter(
    (item) => isSameDownload(item, finished) && waitingDownloads.has(item),
  );

  // All of them first, or the first to start again would wait for the rest.
  waiting.forEach((item) => removeVideoDownloadFromQueue(downloadQueue, item));

  for (const item of waiting) {
    try {
      waitingDownloads.get(item)?.(succeeded);
    } catch (e) {
      console.error(`Failed queueing ${item.songId} after its download`, e);
    }
  }
}

function getJoysoundOggPlaytime(oggBuffer: Buffer): number {
  const FIELD_TAG = new Uint8Array([
    0x70, 0x6c, 0x61, 0x79, 0x74, 0x69, 0x6d, 0x65, 0x3d,
  ]);

  let fieldOffset = 0;
  let fieldLength = 0;

  for (let i = 0; i < oggBuffer.length; i++) {
    const oggSlice = oggBuffer.subarray(i, i + FIELD_TAG.length);

    let isFieldTag = true;

    for (let j = 0; j < oggSlice.length; j++) {
      if (oggSlice[j] !== FIELD_TAG[j]) {
        isFieldTag = false;
        break;
      }
    }

    if (!isFieldTag) {
      continue;
    }

    fieldOffset = i + FIELD_TAG.length;

    fieldLength = oggBuffer.readUInt32LE(i - 4) - FIELD_TAG.length;

    break;
  }

  const playtimeBuffer = oggBuffer.subarray(
    fieldOffset,
    fieldOffset + fieldLength,
  );

  let playtimeString = "";

  for (const char of playtimeBuffer) {
    playtimeString += String.fromCharCode(char);
  }

  return parseInt(playtimeString, 10);
}

// Predownloads already in flight, keyed exactly like the output file. The
// `existsSync` guard below only knows about *finished* downloads, so queueing
// one song twice (a duplicate request, or the same song from two phones) used
// to start a second ffmpeg writing the same `.tmp` as the first. The two
// interleaved their writes and the survivor was a structurally broken mp4
// whose moov carried the other run's box lengths: no trak boxes, no streams,
// unplayable. Worse, whichever one lost the race then hit `renameSync` or
// `unlinkSync` on a path the winner had already moved, and an ENOENT thrown
// from this `exit` handler is an uncaughtException, which `main/index.ts`
// turns into `process.exit(1)` for the entire app.
const damDownloadsInFlight = new Set<string>();

export function downloadDamVideo(
  m3u8Url: string,
  songId: string,
  suffix: string,
): void {
  if (!fs.existsSync(TEMP_FOLDER)) {
    fs.mkdirSync(TEMP_FOLDER);
  }

  const filename = `${TEMP_FOLDER}/${songId}-${suffix}.mp4`;
  const tempFilename = `${filename}.tmp`;

  if (fs.existsSync(filename)) {
    console.info(`${filename} already exists, not redownloading`);
    return;
  }

  if (damDownloadsInFlight.has(filename)) {
    console.info(`${filename} is already downloading, not starting a second`);
    return;
  }

  damDownloadsInFlight.add(filename);

  console.info(`Downloading DAM video to ${filename}`);

  const ffmpegLogFilename = `${TEMP_FOLDER}/dam-${songId}.log`;
  const ffmpegLogStream = fs.createWriteStream(ffmpegLogFilename);

  const ffmpeg = spawn(
    resourcePaths.ffmpeg,
    [
      "-y",
      "-i",
      m3u8Url,
      "-c",
      "copy",
      "-movflags",
      "faststart",
      "-f",
      "mp4",
      tempFilename,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  invariant(ffmpeg.stdout);
  invariant(ffmpeg.stderr);
  pipeToLog(ffmpeg, ffmpegLogStream);
  killWhenStalled(ffmpeg, tempFilename);

  // ffmpeg gives up on a segment it can't fetch, carries on with the next one
  // and still exits 0, so a CDN that starts refusing partway through leaves a
  // file that stops mid-song. A request that works on a retry logs neither of
  // these.
  let missingSegments = false;
  let logTail = "";
  ffmpeg.stderr.on("data", (data) => {
    logTail += data.toString();
    missingSegments ||=
      logTail.includes("Failed to open segment") ||
      logTail.includes("Stream ends prematurely");
    // Enough to catch a message split across two chunks.
    logTail = logTail.slice(-100);
  });

  ffmpeg.on("exit", (code, signal) => {
    damDownloadsInFlight.delete(filename);

    // Nothing in here may throw. This runs on an event-emitter callback, so a
    // throw is an uncaughtException, and `main` answers those by killing the
    // whole app: the GraphQL server, the queue and the renderer, over one
    // failed predownload of one song.
    try {
      if (code === 0 && !missingSegments) {
        fs.renameSync(tempFilename, filename);
      } else {
        // With no local file, Player streams the song instead.
        console.error(
          `Error downloading DAM video with ID ${songId}: code=${code}, signal=${signal}, missingSegments=${missingSegments}, log=${ffmpegLogFilename}`,
        );
        if (fs.existsSync(tempFilename)) {
          fs.unlinkSync(tempFilename);
        }
      }
    } catch (e) {
      console.error(
        `Failed cleaning up DAM download of ${songId} (code=${code}, signal=${signal}), leaving it to be redownloaded`,
        e,
      );
    }
  });

  ffmpeg.on("error", (e) => {
    damDownloadsInFlight.delete(filename);
    console.error(`Failed spawning ffmpeg for DAM video ${songId}`, e);
  });
}

function makeJoysoundFFmpegCall(
  songId: string,
  ffmpegArgs: string[],
  ffmpegLogFilename: string,
  onStderrData: null | ((data: Buffer) => any),
  onExit: null | ((code: number, signal: number) => any),
  stdinBuffer: Buffer | string | null,
): ChildProcess {
  const ffmpegLogStream = fs.createWriteStream(ffmpegLogFilename, {
    flags: "a",
  });

  const ffmpeg = spawn(resourcePaths.ffmpeg, ffmpegArgs, {
    stdio: ["pipe", "pipe", "pipe"],
  });

  invariant(ffmpeg.stdin);
  invariant(ffmpeg.stdout);
  invariant(ffmpeg.stderr);

  pipeToLog(ffmpeg, ffmpegLogStream);

  if (onStderrData) {
    ffmpeg.stderr.on("data", onStderrData);
  }

  if (onExit) {
    ffmpeg.on("exit", onExit);
    // If ffmpeg fails to even launch (e.g. missing binary), Node emits
    // "error" instead of "exit". Without this, callers relying on onExit
    // to reject/clean up would otherwise hang forever.
    ffmpeg.on("error", (err) => {
      console.error(
        `Error spawning ffmpeg for songId ${songId}: ${err.message}`,
      );
      onExit(-1, 0);
    });
  }

  if (stdinBuffer) {
    // See decodeToPcm's identical guard: an unhandled stdin stream "error"
    // (e.g. EPIPE if ffmpeg exits early) crashes the process, not just this
    // call. The onExit/error handlers above already report/reject.
    ffmpeg.stdin.on("error", () => undefined);
    ffmpeg.stdin.write(stdinBuffer);
    ffmpeg.stdin.end();
  }

  return ffmpeg;
}

function downloadJoysoundVideoPromise(
  songId: string,
  videoUrl: string,
  downloadQueue: DownloadQueueItem[],
  downloadQueueItem: DownloadQueueItem,
  tempFilename: string,
  ffmpegLogFilename: string,
): Promise<number> {
  return new Promise((resolve, reject) => {
    let songFrames = 0;
    let ffmpegLog = "";

    const ffmpegArgs = [
      // Goes on from where the connection broke off.
      "-reconnect",
      "1",
      "-reconnect_delay_max",
      "5",
      "-i",
      videoUrl,
      "-c",
      "copy",
      "-movflags",
      "faststart",
      "-f",
      "mp4",
      "-y",
      tempFilename,
    ];

    const onStderrData = (ffmpegData: Buffer) => {
      ffmpegLog += ffmpegData.toString();

      // ffmpeg writes the label and the time separately, so they can arrive in
      // two pieces.
      const durationMatchData =
        songFrames === 0 && ffmpegLog.match(/Duration:\s*(\d+):(\d+):(\d+)\./);

      if (durationMatchData) {
        let songDuration = 0;

        songDuration += parseInt(durationMatchData[1], 10) * 3600;
        songDuration += parseInt(durationMatchData[2], 10) * 60;
        songDuration += parseInt(durationMatchData[3], 10);

        songFrames = songDuration * 30;
      }

      if (songFrames > 0) {
        handleFFmpegDownloadLog(
          ffmpegData.toString(),
          songFrames,
          downloadQueueItem,
        );
      }
    };

    const onExit = (code: number, signal: number) => {
      // Out of attempts to reconnect, ffmpeg keeps what it has and exits 0. A
      // video that is damaged on the server is kept: it would never get better.
      // The second wording is that of ffmpeg 6.0, which Apple Silicon gets.
      const cutOff =
        /Error (during demuxing|demuxing input file \d+): (?!Invalid data)/.test(
          ffmpegLog,
        );

      if (code === 0 && !cutOff) {
        resolve(code);
      } else {
        console.error(
          `Error downloading Joysound video with ID ${songId}: url=${videoUrl}, code=${code}, signal=${signal}, cutOff=${cutOff}, log=${ffmpegLogFilename}`,
        );

        reject(code);
      }
    };

    const ffmpeg = makeJoysoundFFmpegCall(
      songId,
      ffmpegArgs,
      ffmpegLogFilename,
      onStderrData,
      onExit,
      null,
    );
    killWhenStalled(ffmpeg, tempFilename);
  });
}

function downloadJoysoundYoutubeVideoPromise(
  songId: string,
  youtubeVideoId: string,
  downloadQueue: DownloadQueueItem[],
  downloadQueueItem: DownloadQueueItem,
  tempFilename: string,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const ytdlpLogFilename = `${TEMP_FOLDER}/yt-${youtubeVideoId}.log`;
    // Append so a failed first attempt's output survives the retry's run
    // instead of being truncated away. It's the only record of why the
    // first attempt failed.
    const ytdlpLogStream = fs.createWriteStream(ytdlpLogFilename, {
      flags: "a",
    });

    let logText = "";

    const ytdlp = spawn(
      resourcePaths.ytdlp,
      [
        ...YTDLP_BASE_ARGS,
        ...youtubeCookieArgs(),
        ...youtubeJsRuntimeArgs(),
        ...YOUTUBE_NO_LIVE_ARGS,
        "-S",
        "res:720,ext:mp4",
        // Grab the audio alongside the video in this one extraction. The
        // composite itself uses the JOYSOUND ogg, not this audio, but
        // computeYoutubeIntroSync needs the MV's audio to measure the
        // offset, and pulling it here means one yt-dlp extraction per song
        // instead of two (a video-only "-f bv" fetch plus a separate "-f ba"
        // one), which is what was burning through YouTube's rate limit.
        "-f",
        "bv+ba/b",
        "--recode",
        "mp4",
        "-N",
        "4",
        "--ffmpeg-location",
        resourcePaths.ffmpeg,
        "-o",
        tempFilename + ".mp4",
        "--",
        youtubeVideoId!,
      ],
      {
        env: youtubeSpawnEnv(),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    invariant(ytdlp.stdout);
    invariant(ytdlp.stderr);

    pipeToLog(ytdlp, ytdlpLogStream);

    ytdlp.stdout.on("data", (data) => {
      logText += data.toString();
      handleYoutubeDownloadLog(data.toString(), downloadQueueItem);
    });
    ytdlp.stderr.on("data", (data) => {
      logText += data.toString();
    });

    ytdlp.on("error", (err) => {
      console.error(
        `Error spawning yt-dlp for Youtube Video with ID ${youtubeVideoId}: ${err.message}`,
      );
      reject(err);
    });

    ytdlp.on("exit", (code, signal) => {
      if (code === 0) {
        // Runs on an event-emitter callback: an uncaught throw here is an
        // uncaughtException, which kills the whole app rather than just this
        // song's download.
        try {
          fs.unlinkSync(tempFilename);
          fs.renameSync(tempFilename + ".mp4", tempFilename);
        } catch (e) {
          reject(e);
          return;
        }

        resolve(code);
      } else {
        console.error(
          `Error downloading Youtube Video with ID ${youtubeVideoId}: code=${code}, signal=${signal}, log=${ytdlpLogFilename}`,
        );

        const error: YoutubeDownloadFailure = new Error(
          `yt-dlp exited with code ${code}, log=${ytdlpLogFilename}`,
        );
        error.rateLimited = isYoutubeRateLimited(logText);
        reject(error);
      }
    });
  });
}

// --- YouTube video-offset detection (experimental, best-effort) ---
//
// A downloaded YouTube MV rarely lines up 1:1 with the Joysound karaoke
// track it gets composited under: the MV may open with a non-song intro
// (album art, a spoken bit, a visual hook), and the karaoke arrangement may
// itself have extra material at the head (a count-off, a longer intro) that
// the original recording doesn't. The signed offset between the two is
// estimated by cross-correlating cheap amplitude envelopes of several
// windows of the karaoke audio against the MV's own audio. Windows are
// sampled from *inside* the song rather than just its head, because the head
// is exactly where karaoke arrangements diverge most from the original
// (count-offs, re-arranged intros).
//
// The estimate runs in three stages:
//
// 1. A coarse (100ms-envelope) scan of every lag at every anchor collects
//    *all* local correlation peaks as candidate offsets, not merely each
//    anchor's best match. On repetitive songs a phrase-aliased ghost offset
//    (one riff repetition away) routinely outscores the true offset at
//    coarse resolution (the Shintakarajima bug), so no single argmax can be
//    trusted; the true offset just has to make the candidate list.
// 2. Each candidate is refined on a fine (10ms) envelope drift-tolerantly:
//    every anchor reports its own best fine offset within a small window
//    around the candidate (karaoke re-recordings genuinely drift by
//    hundreds of ms across a song, so demanding one exact offset at every
//    anchor collapses honest candidates, as the Zankoku-na-Tenshi-no-These
//    regression showed), the score-weighted median of those per-anchor peaks
//    becomes the candidate's refined offset, and its validation score is
//    the mean of the per-anchor maxima around it.
// 3. The top refined candidates are ranked by guide-melody salience: does
//    the MV's audio actually contain the guide melody's pitches at the
//    times this offset predicts (Goertzel power on-pitch vs off-pitch over
//    the first 30s of sung notes)? Envelope correlation measures "the mix
//    is loud in the same places", which phrase aliases fake convincingly;
//    the melody-vs-accompaniment distinction is what they can't fake. On
//    every measured song the melody margin between true offset and best
//    alias (>=0.37) dwarfs the envelope margin (sometimes inverted), so a
//    confident melody ranking overrides the envelope one; the envelope
//    winner (with confidence gates) is the fallback when melody data is
//    missing or its ranking is ambiguous.
//
// A positive offset means the MV has extra head material: trim it off with
// -ss when compositing. A negative offset means the karaoke track has extra
// head material: delay the video by front-padding it with its frozen first
// frame (padJoysoundVideoPromise). If no candidate survives, onset
// alignment (below) is the last resort before giving up.
//
// After an offset is chosen (by any method), measureVideoDriftAround checks
// whether the two tracks even run at the same tempo: some MV uploads are
// speed-shifted (e.g. +1.19% on Romeo-to-Cinderella 9HrOqmiEsN8, a smooth
// 3.3s of drift over the song, which no constant offset can sync). Anchors
// across the whole track each report their local best offset, a weighted
// linear fit recovers the rate difference, and the compose pipeline slows
// or speeds the video's timestamps to match (stretchJoysoundVideoPromise,
// a copy-codec -itsscale remux) before the usual trim/pad.
//
// Last, findWholeMelodyOffset compares the result with every other offset the
// video has room for, and replaces it when the melody of the whole song clearly
// belongs somewhere else, such as after a story of more than MAX_OFFSET.

const INTRO_SYNC_REFERENCE_SEC = 20;
const INTRO_SYNC_MAX_DECODE_SEC = 600;
const INTRO_SYNC_MAX_OFFSET_MS = 40000;
const INTRO_SYNC_CONFIDENCE_THRESHOLD = 0.5;
const INTRO_SYNC_FIRST_ANCHOR_SEC = 10;
const INTRO_SYNC_ANCHOR_STEP_SEC = 15;
const INTRO_SYNC_LAST_ANCHOR_SEC = 120;
const INTRO_SYNC_ENVELOPE_WINDOW_MS = 100;
const INTRO_SYNC_FINE_WINDOW_MS = 10;
const INTRO_SYNC_SAMPLE_RATE_HZ = 8000;
// Candidate handling. Coarse local peaks within MERGE_MS of a stronger one
// are the same peak sampled off-grid, not a separate candidate. The
// refinement cap bounds main-process CPU on pathologically repetitive
// tracks; the worst observed true-candidate coarse rank is 20
// (Shintakarajima). DRIFT_TOLERANCE is how far an individual anchor's fine
// peak may sit from the candidate and still count as the same alignment
// (covers real tempo drift, observed up to ~150ms plus coarse-grid error;
// must stay well under the closest observed alias spacing, ~1.7s), and
// anchors whose peak stays below PEAK_VOTE_FLOOR don't vote on where the
// refined offset lands. For the envelope-only fallback decision,
// MIN_MEAN_SCORE gates the winner's mean per-anchor correlation and
// MIN_RUNNER_UP_MARGIN declares the measurement inconclusive when a
// well-separated second candidate scores nearly as well.
const INTRO_SYNC_CANDIDATE_MERGE_MS = 300;
const INTRO_SYNC_MAX_REFINE_CANDIDATES = 32;
const INTRO_SYNC_DRIFT_TOLERANCE_MS = 1000;
const INTRO_SYNC_PEAK_VOTE_FLOOR = 0.4;
const INTRO_SYNC_MIN_MEAN_SCORE = 0.5;
const INTRO_SYNC_RUNNER_UP_SEPARATION_MS = 1500;
const INTRO_SYNC_MIN_RUNNER_UP_MARGIN = 0.05;
// Guide-melody salience selection. Scores are log10(on-pitch power /
// off-pitch power) averaged over the first HEAD_NOTES_SEC of sung notes;
// observed true offsets score 1.65-2.04 and aliases 0.69-1.28, so MIN_SCORE
// rejects rankings where nothing really matches (e.g. a live MV) and
// MIN_MARGIN rejects ambiguous ones (observed true margins: 0.37-0.99) -
// both fall back to the envelope decision.
const INTRO_SYNC_MELODY_TOP_K = 8;
const INTRO_SYNC_MELODY_HEAD_NOTES_SEC = 30;
const INTRO_SYNC_MELODY_MIN_SCORE = 1.0;
const INTRO_SYNC_MELODY_MIN_MARGIN = 0.3;
// A JOYSOUND re-recording need not share the master's key. Piano Man (15410)
// sits exactly a semitone below Billy Joel's own upload, which put the sung
// melody 1 semitone off the on-pitch probes and between the +-1.5/+-2.5
// off-pitch ones: every candidate scored 0.17-0.78, the whole ranking fell
// under MIN_SCORE, melody abstained, and the far cruder onset fallback picked
// an offset 1.3s out. Probing a few semitones either way recovers it. The
// same candidates score 1.04-1.26 at +1. One transposition is chosen for the
// whole ranking rather than per candidate, so the margin test stays
// apples-to-apples and the wider search can't inflate a single candidate; ties
// prefer the untransposed reading.
const INTRO_SYNC_MELODY_TRANSPOSE_SEMIS = [0, 1, -1, 2, -2, 3, -3];
// Onset-alignment fallback (used when the interior-window cross-correlation
// can't reach a confident consensus, which is the common case, because a
// JOYSOUND karaoke re-recording rarely envelope-correlates with the original
// master). Detects where the music actually starts in each track and aligns
// those points. ONSET_HEAD_SEC bounds the region used to establish the loud
// reference level; ONSET_THRESHOLD_FRAC of that level marks "music has
// started"; ONSET_SMOOTH_MS smooths out transient clicks before the crossing.
const INTRO_SYNC_ONSET_HEAD_SEC = 90;
const INTRO_SYNC_ONSET_THRESHOLD_FRAC = 0.15;
const INTRO_SYNC_ONSET_SMOOTH_MS = 300;
// Tempo-drift measurement (speed-shifted MV uploads). Shorter reference
// windows than refinement (a 20s window smears ~240ms internally at ~1.2%
// drift, flattening the very peaks being measured), and a much lower peak
// floor: drift-smeared honest peaks legitimately score only 0.13-0.28, and
// it's the robust line fit, not the floor, that rejects garbage
// (unrelated peaks don't fall on a line). Collection windows are centered
// on the caller's offset and widen with anchor position: they must absorb
// the seed's own error (up to SEED_TOLERANCE, since a seed chosen assuming
// constant offset sits mid-drift, over a second off the head alignment)
// plus drift accumulated at up to RATE_SCAN_BOUND. Line selection is
// RANSAC-style because no single per-anchor argmax can be trusted (same
// lesson as the coarse candidate scan): on Romeo-to-Cinderella a phrase
// alias near the video head outscored every honest peak 0.57-vs-0.2 and a
// greedy walk seeded on it nulled the whole measurement. Pair hypotheses
// include same-track (constant, slope ~0) lines, so a non-drifting song
// resolves to a sub-MIN_RATE slope and no stretch. Fit gates: enough
// voters over a long enough baseline for the rate to be trustworthy,
// residuals small enough that the drift is actually linear, and rate
// bounds. Below MIN_RATE a constant offset is within normal karaoke
// wander (~0.1%) so don't touch the video, above MAX_RATE it's not a
// speed-shift, it's a different arrangement.
const INTRO_SYNC_DRIFT_REFERENCE_SEC = 8;
const INTRO_SYNC_DRIFT_SEED_TOLERANCE_MS = 2500;
const INTRO_SYNC_DRIFT_RATE_SCAN_BOUND = 0.02;
const INTRO_SYNC_DRIFT_PEAK_FLOOR = 0.12;
const INTRO_SYNC_DRIFT_PEAKS_PER_ANCHOR = 8;
const INTRO_SYNC_DRIFT_PEAK_SEPARATION_MS = 400;
const INTRO_SYNC_DRIFT_MIN_BASELINE_MS = 60000;
const INTRO_SYNC_DRIFT_INLIER_TOLERANCE_MS = 250;
const INTRO_SYNC_DRIFT_FINE_TOLERANCE_MS = 300;
const INTRO_SYNC_DRIFT_MIN_VOTERS = 8;
const INTRO_SYNC_DRIFT_MIN_SPAN_MS = 120000;
const INTRO_SYNC_DRIFT_MAX_RESIDUAL_MS = 250;
const INTRO_SYNC_DRIFT_MIN_RATE = 0.003;
const INTRO_SYNC_DRIFT_MAX_RATE = 0.05;
// Drift cross-check. measureVideoDriftAround only ever sees envelope peaks,
// and a karaoke re-recording that wanders non-linearly can hand its RANSAC
// fit a convincing line through part of the song: Piano Man's true offset
// traces -1800 -> -1050 -> -2750ms, a lambda no rate fits, and stretching to
// the line it found lands the last chorus ~3.7s out. So before stretching,
// re-score the proposed drift against the best constant offset using the
// guide melody, the same arbiter that picks the offset in the first place,
// and keep the constant when it wins clearly. This also caught a live
// regression: on Zankoku na Tenshi no Teeze the drift fit was overwriting the
// melody's (correct, previously hand-validated) -11900ms with -10799ms plus a
// 1.6% stretch. CHECK_NOTES caps the sample while still spanning the whole
// song (a rate error shows up at the ends), SEARCH/STEP bound the constant
// refinement around the seed, and the gates mirror melody selection's: the
// constant has to be a confident match and clearly better, or the fit stands.
const INTRO_SYNC_DRIFT_CHECK_NOTES = 64;
const INTRO_SYNC_DRIFT_CHECK_SEARCH_MS = 800;
const INTRO_SYNC_DRIFT_CHECK_STEP_MS = 50;
const INTRO_SYNC_DRIFT_CHECK_MIN_MARGIN = 0.1;
// Whole-melody check. Everything above starts from envelope peaks within
// MAX_OFFSET of the start, so when the right offset is not among them (a story
// before the song longer than that, or a peak that fell between two coarse
// windows) the best phrase alias can pass every gate. This check needs no
// candidates: it tries every offset at which the video can hold the whole
// melody. A phrase alias can fake the head notes, so an offset only counts
// when the melody sounds in every part of the song: MIN_PART_SCORE in each of
// PARTS equal groups of notes, each matching best within MAX_WANDER of that
// same offset, which leaves out videos that drift or wander. It also has to
// score MIN_SCORE overall and beat every other alignment, and the one chosen
// so far, by MIN_MARGIN. Shifting a song against itself always leaves one end
// without its notes, and a video that repeats the song ties with itself. On
// generated songs true offsets scored 1.7-3.0 and at least 0.55 more than any
// alias, and 1100 pairs of different songs reached 1.2 with margins under 0.2.
// FRAME_MS is both the resolution of the spectrum and the step between
// offsets.
const INTRO_SYNC_WHOLE_FRAME_MS = 100;
const INTRO_SYNC_WHOLE_PARTS = 6;
const INTRO_SYNC_WHOLE_MIN_SCORE = 1.4;
const INTRO_SYNC_WHOLE_MIN_PART_SCORE = 0.8;
const INTRO_SYNC_WHOLE_MAX_WANDER_MS = 300;
const INTRO_SYNC_WHOLE_MIN_MARGIN = 0.5;
// The analysis takes a second or more on a repetitive song, on the same event
// loop that answers the phones and serves the video files to the TV. Its loops
// give way to everything else once they have held the event loop this long.
const INTRO_SYNC_MAX_TURN_MS = 8;

let introSyncTurnStartMs = 0;

async function yieldAfterLongTurn(): Promise<void> {
  if (performance.now() - introSyncTurnStartMs < INTRO_SYNC_MAX_TURN_MS) {
    return;
  }
  await new Promise<void>((resolve) => setImmediate(resolve));
  introSyncTurnStartMs = performance.now();
}

// Decodes an audio file or in-memory buffer to raw mono PCM at
// INTRO_SYNC_SAMPLE_RATE_HZ, capped to maxDurationSec of output.
function decodeToPcm(
  input: string | Buffer,
  maxDurationSec: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const ffmpeg = spawn(
      resourcePaths.ffmpeg,
      [
        "-i",
        typeof input === "string" ? input : "-",
        "-t",
        maxDurationSec.toString(),
        "-ac",
        "1",
        "-ar",
        INTRO_SYNC_SAMPLE_RATE_HZ.toString(),
        "-f",
        "s16le",
        "-",
      ],
      { stdio: ["pipe", "pipe", "ignore"] },
    );

    invariant(ffmpeg.stdin);
    invariant(ffmpeg.stdout);

    const chunks: Buffer[] = [];
    ffmpeg.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));

    ffmpeg.on("error", reject);
    ffmpeg.on("exit", (code) => {
      if (code === 0) {
        resolve(Buffer.concat(chunks));
      } else {
        reject(new Error(`ffmpeg PCM decode exited with code ${code}`));
      }
    });

    // If ffmpeg exits (or never starts reading) while a large buffer is still
    // being written to its stdin, Node emits an "error" (e.g. EPIPE) on the
    // stdin stream itself, not on the ChildProcess. Left unhandled, that's
    // an uncaught exception that crashes the whole process rather than just
    // rejecting this promise. The process-level "error"/"exit" handlers
    // above already report/reject appropriately.
    ffmpeg.stdin.on("error", () => undefined);

    if (typeof input !== "string") {
      ffmpeg.stdin.write(input);
    }
    ffmpeg.stdin.end();
  });
}

async function computeRmsEnvelope(
  pcm: Buffer,
  windowMs: number,
): Promise<number[]> {
  const windowSamples = Math.round(
    (windowMs / 1000) * INTRO_SYNC_SAMPLE_RATE_HZ,
  );
  const windowBytes = windowSamples * 2; // 16-bit samples
  const envelope: number[] = [];

  for (
    let offset = 0;
    offset + windowBytes <= pcm.length;
    offset += windowBytes
  ) {
    if (envelope.length % 100 === 0) await yieldAfterLongTurn();
    let sumSquares = 0;
    for (let i = offset; i < offset + windowBytes; i += 2) {
      const sample = pcm.readInt16LE(i);
      sumSquares += sample * sample;
    }
    envelope.push(Math.sqrt(sumSquares / windowSamples));
  }

  return envelope;
}

function pearsonCorrelationAt(
  a: number[],
  aStart: number,
  b: number[],
  bStart: number,
  n: number,
): number {
  if (n === 0) return 0;

  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < n; i++) {
    sumA += a[aStart + i];
    sumB += b[bStart + i];
  }
  const meanA = sumA / n;
  const meanB = sumB / n;

  let numerator = 0;
  let denomA = 0;
  let denomB = 0;
  for (let i = 0; i < n; i++) {
    const da = a[aStart + i] - meanA;
    const db = b[bStart + i] - meanB;
    numerator += da * db;
    denomA += da * da;
    denomB += db * db;
  }

  const denom = Math.sqrt(denomA * denomB);
  return denom === 0 ? 0 : numerator / denom;
}

interface OffsetCandidate {
  offsetMs: number;
  score: number;
}

// Anchor positions (ms into the karaoke track) at which
// INTRO_SYNC_REFERENCE_SEC-long comparison windows are taken.
function anchorPositionsMs(karaokeEnvelope: number[]): number[] {
  const windowMs = INTRO_SYNC_ENVELOPE_WINDOW_MS;
  const referenceWindows = (INTRO_SYNC_REFERENCE_SEC * 1000) / windowMs;

  const anchorsMs: number[] = [];
  for (
    let anchorSec = INTRO_SYNC_FIRST_ANCHOR_SEC;
    anchorSec <= INTRO_SYNC_LAST_ANCHOR_SEC &&
    (anchorSec * 1000) / windowMs + referenceWindows <= karaokeEnvelope.length;
    anchorSec += INTRO_SYNC_ANCHOR_STEP_SEC
  ) {
    anchorsMs.push(anchorSec * 1000);
  }
  // Very short track: fall back to matching from the head.
  if (anchorsMs.length === 0 && referenceWindows <= karaokeEnvelope.length) {
    anchorsMs.push(0);
  }
  return anchorsMs;
}

// Per-anchor best fine-envelope match near a candidate offset: each anchor
// reports the offset (within DRIFT_TOLERANCE of the candidate) where it
// correlates best, and how well. This is what makes refinement
// drift-tolerant. Anchors vote on where the alignment is instead of being
// scored against one exact offset. Do NOT score a candidate by taking a
// window-max around an arbitrary center instead: that makes the score flat
// across the whole window and even rewards centers that straddle two alias
// tracks, catching each anchor's peak from whichever track is closer.
async function anchorFinePeaksAround(
  karaokeFineEnvelope: number[],
  videoFineEnvelope: number[],
  anchorsMs: number[],
  centerMs: number,
): Promise<OffsetCandidate[]> {
  const windowMs = INTRO_SYNC_FINE_WINDOW_MS;
  const referenceWindows = (INTRO_SYNC_REFERENCE_SEC * 1000) / windowMs;

  const peaks: OffsetCandidate[] = [];
  for (const anchorMs of anchorsMs) {
    await yieldAfterLongTurn();
    const anchorWindows = anchorMs / windowMs;
    if (anchorWindows + referenceWindows > karaokeFineEnvelope.length) {
      continue;
    }
    let best: OffsetCandidate | null = null;
    for (
      let offsetMs = centerMs - INTRO_SYNC_DRIFT_TOLERANCE_MS;
      offsetMs <= centerMs + INTRO_SYNC_DRIFT_TOLERANCE_MS;
      offsetMs += windowMs
    ) {
      const videoStart = anchorWindows + offsetMs / windowMs;
      if (
        videoStart < 0 ||
        videoStart + referenceWindows > videoFineEnvelope.length
      ) {
        continue;
      }
      const score = pearsonCorrelationAt(
        karaokeFineEnvelope,
        anchorWindows,
        videoFineEnvelope,
        videoStart,
        referenceWindows,
      );
      if (best === null || score > best.score) {
        best = { offsetMs, score };
      }
    }
    if (best !== null) {
      peaks.push(best);
    }
  }
  return peaks;
}

// Median of the anchors' peak offsets, weighted by their correlation. The
// consensus alignment among anchors that actually matched something.
function weightedMedianOffsetMs(peaks: OffsetCandidate[]): number {
  const sorted = [...peaks].sort((a, b) => a.offsetMs - b.offsetMs);
  const total = sorted.reduce((acc, peak) => acc + peak.score, 0);
  let cumulative = 0;
  for (const peak of sorted) {
    cumulative += peak.score;
    if (cumulative >= total / 2) {
      return peak.offsetMs;
    }
  }
  return sorted[sorted.length - 1].offsetMs;
}

// Stages 1+2 (see the block comment above the constants): coarse candidate
// collection, then drift-tolerant fine refinement + validation. Returns
// refined candidates ranked by mean per-anchor envelope correlation,
// deduplicated so entries are genuinely distinct alignments (at least
// RUNNER_UP_SEPARATION apart). Offsets are video-minus-karaoke ms
// (positive: video has extra head material; negative: karaoke does).
async function estimateVideoOffsetCandidates(
  karaokeEnvelope: number[],
  videoEnvelope: number[],
  karaokeFineEnvelope: number[],
  videoFineEnvelope: number[],
): Promise<OffsetCandidate[]> {
  const windowMs = INTRO_SYNC_ENVELOPE_WINDOW_MS;
  const referenceWindows = (INTRO_SYNC_REFERENCE_SEC * 1000) / windowMs;
  const anchorsMs = anchorPositionsMs(karaokeEnvelope);

  // Stage 1: coarse scan. Keep every local correlation peak as a candidate,
  // not merely each anchor's best. On repetitive songs the true offset often
  // sits *behind* a phrase-aliased ghost at coarse resolution.
  const candidates: OffsetCandidate[] = [];
  for (const anchorMs of anchorsMs) {
    const anchorWindows = anchorMs / windowMs;
    if (anchorWindows + referenceWindows > karaokeEnvelope.length) {
      continue;
    }

    const scores: number[] = [];
    for (let lag = 0; lag + referenceWindows <= videoEnvelope.length; lag++) {
      if (lag % 500 === 0) await yieldAfterLongTurn();
      scores.push(
        pearsonCorrelationAt(
          karaokeEnvelope,
          anchorWindows,
          videoEnvelope,
          lag,
          referenceWindows,
        ),
      );
    }

    for (let lag = 1; lag + 1 < scores.length; lag++) {
      const offsetMs = (lag - anchorWindows) * windowMs;
      if (
        Math.abs(offsetMs) <= INTRO_SYNC_MAX_OFFSET_MS &&
        scores[lag] >= INTRO_SYNC_CONFIDENCE_THRESHOLD &&
        scores[lag] >= scores[lag - 1] &&
        scores[lag] >= scores[lag + 1]
      ) {
        candidates.push({ offsetMs, score: scores[lag] });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const merged: OffsetCandidate[] = [];
  for (const candidate of candidates) {
    if (merged.length >= INTRO_SYNC_MAX_REFINE_CANDIDATES) {
      break;
    }
    if (
      merged.every(
        (m) =>
          Math.abs(m.offsetMs - candidate.offsetMs) >
          INTRO_SYNC_CANDIDATE_MERGE_MS,
      )
    ) {
      merged.push(candidate);
    }
  }

  // Stage 2: drift-tolerant refinement. Each anchor votes on where the
  // alignment near this candidate really is (also fixing the coarse grid's
  // 100ms quantization, which is audible); the weighted median of the votes
  // is the refined offset, validated by re-collecting per-anchor maxima
  // around it.
  const refined: OffsetCandidate[] = [];
  for (const candidate of merged) {
    const peaks = await anchorFinePeaksAround(
      karaokeFineEnvelope,
      videoFineEnvelope,
      anchorsMs,
      candidate.offsetMs,
    );
    // A candidate scored on a cherry-picked remnant of anchors can't win.
    if (peaks.length < Math.ceil(anchorsMs.length / 2)) {
      continue;
    }
    const voters = peaks.filter(
      (peak) => peak.score >= INTRO_SYNC_PEAK_VOTE_FLOOR,
    );
    if (voters.length === 0) {
      continue;
    }
    const offsetMs = weightedMedianOffsetMs(voters);
    if (Math.abs(offsetMs) > INTRO_SYNC_MAX_OFFSET_MS) {
      continue;
    }

    const validationPeaks = await anchorFinePeaksAround(
      karaokeFineEnvelope,
      videoFineEnvelope,
      anchorsMs,
      offsetMs,
    );
    if (validationPeaks.length < Math.ceil(anchorsMs.length / 2)) {
      continue;
    }
    const score =
      validationPeaks.reduce((acc, peak) => acc + peak.score, 0) /
      validationPeaks.length;
    refined.push({ offsetMs, score });
  }
  refined.sort((a, b) => b.score - a.score);

  // Nearby candidates routinely refine onto the same alignment; keep only
  // genuinely distinct ones.
  const separated: OffsetCandidate[] = [];
  for (const candidate of refined) {
    if (
      separated.every(
        (s) =>
          Math.abs(s.offsetMs - candidate.offsetMs) >
          INTRO_SYNC_RUNNER_UP_SEPARATION_MS,
      )
    ) {
      separated.push(candidate);
    }
  }
  return separated;
}

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

// Goertzel power of one frequency over a PCM span - O(n) per probe
// frequency, so no FFT machinery is needed for the handful of probes per
// note.
function goertzelPower(
  pcm: Float64Array,
  startSample: number,
  endSample: number,
  freqHz: number,
): number {
  const omega = (2 * Math.PI * freqHz) / INTRO_SYNC_SAMPLE_RATE_HZ;
  const coeff = 2 * Math.cos(omega);
  let s1 = 0;
  let s2 = 0;
  for (let i = startSample; i < endSample; i++) {
    const s0 = pcm[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  const sampleCount = endSample - startSample;
  return (s1 * s1 + s2 * s2 - coeff * s1 * s2) / (sampleCount * sampleCount);
}

// log10 ratio of on-pitch to off-pitch power for one guide note mapped onto
// the video's audio. On-pitch probes the note's fundamental and the octave
// above (the sung melody sits at one or the other relative to the guide
// synth's register) with +-25-cent slack for vibrato/tuning; off-pitch
// probes +-1.5/+-2.5 semitones, close enough to share the local spectral
// tilt, but never part of the same sung note. Null when the mapped span is
// too short to resolve or the probes would exceed Nyquist.
function noteSalienceAt(
  videoPcm: Float64Array,
  startSample: number,
  endSample: number,
  midi: number,
): number | null {
  if (endSample - startSample < INTRO_SYNC_SAMPLE_RATE_HZ / 20) return null;
  if (midiToHz(midi + 12.25) >= INTRO_SYNC_SAMPLE_RATE_HZ / 2) return null;

  let onPower = 0;
  for (const octave of [0, 12]) {
    for (const cents of [-25, 0, 25]) {
      onPower = Math.max(
        onPower,
        goertzelPower(
          videoPcm,
          startSample,
          endSample,
          midiToHz(midi + octave + cents / 100),
        ),
      );
    }
  }

  let offPower = 0;
  let offCount = 0;
  for (const octave of [0, 12]) {
    for (const semis of [-2.5, -1.5, 1.5, 2.5]) {
      offPower += goertzelPower(
        videoPcm,
        startSample,
        endSample,
        midiToHz(midi + octave + semis),
      );
      offCount++;
    }
  }

  return Math.log10((onPower + 1e-9) / (offPower / offCount + 1e-9));
}

// Mean note salience under an arbitrary karaoke-time -> video-time map: do the
// guide melody's pitches actually sound in the video's audio where this
// alignment predicts? A constant offset is the usual map; the drift
// cross-check passes the stretched one. semitoneShift transposes the guide
// notes onto the video's key (see INTRO_SYNC_MELODY_TRANSPOSE_SEMIS). Null
// when fewer than half the notes could be scored (the map puts them outside
// the video).
async function melodySalienceUnderMap(
  videoPcm: Float64Array,
  notes: GuideMelodyNote[],
  mapKaraokeMs: (karaokeMs: number) => number,
  semitoneShift: number,
): Promise<number | null> {
  let sum = 0;
  let count = 0;
  for (const note of notes) {
    await yieldAfterLongTurn();
    const startSample = Math.round(
      (mapKaraokeMs(note.startMs) / 1000) * INTRO_SYNC_SAMPLE_RATE_HZ,
    );
    const endSample = Math.round(
      (mapKaraokeMs(note.endMs) / 1000) * INTRO_SYNC_SAMPLE_RATE_HZ,
    );
    if (startSample < 0 || endSample > videoPcm.length) {
      continue;
    }
    const salience = noteSalienceAt(
      videoPcm,
      startSample,
      endSample,
      note.midi + semitoneShift,
    );
    if (salience !== null) {
      sum += salience;
      count++;
    }
  }
  return count < notes.length / 2 ? null : sum / count;
}

// Mean note salience of a plain constant-offset alignment.
function melodySalienceAt(
  videoPcm: Float64Array,
  headNotes: GuideMelodyNote[],
  offsetMs: number,
  semitoneShift: number,
): Promise<number | null> {
  return melodySalienceUnderMap(
    videoPcm,
    headNotes,
    (karaokeMs) => karaokeMs + offsetMs,
    semitoneShift,
  );
}

interface MelodyRanking {
  candidate: OffsetCandidate;
  melody: number;
}

// Stage 3 + final decision (see the block comment above the constants):
// melody-salience ranking with confidence gates, falling back to the
// envelope ranking with its own gates. Null means nothing was confident
// enough, and the caller falls through to onset alignment.
async function chooseVideoOffset(
  candidates: OffsetCandidate[],
  videoPcm: Float64Array,
  guideMelodyNotes: GuideMelodyNote[] | null,
): Promise<{ offsetMs: number; method: string } | null> {
  if (candidates.length === 0) {
    return null;
  }

  if (guideMelodyNotes !== null && guideMelodyNotes.length > 0) {
    const firstNoteMs = guideMelodyNotes[0].startMs;
    const headNotes = guideMelodyNotes.filter(
      (note) =>
        note.startMs < firstNoteMs + INTRO_SYNC_MELODY_HEAD_NOTES_SEC * 1000,
    );
    const topCandidates = candidates.slice(0, INTRO_SYNC_MELODY_TOP_K);

    // Rank the candidates once per transposition and keep the reading that
    // fits the video's key best overall. Scoring each candidate at its own
    // best transposition instead would let every candidate cherry-pick a
    // flattering key, which flattens the margin the gate below depends on.
    let best: { semitoneShift: number; ranked: MelodyRanking[] } | null = null;
    for (const semitoneShift of INTRO_SYNC_MELODY_TRANSPOSE_SEMIS) {
      const ranked: MelodyRanking[] = [];
      for (const candidate of topCandidates) {
        const melody = await melodySalienceAt(
          videoPcm,
          headNotes,
          candidate.offsetMs,
          semitoneShift,
        );
        if (melody !== null) ranked.push({ candidate, melody });
      }
      ranked.sort((a, b) => b.melody - a.melody);
      // Strictly greater, and the shift list leads with 0, so an untransposed
      // reading holds the tie.
      if (
        ranked.length > 0 &&
        (best === null || ranked[0].melody > best.ranked[0].melody)
      ) {
        best = { semitoneShift, ranked };
      }
    }

    if (best !== null) {
      const { ranked } = best;
      const shift = `${best.semitoneShift >= 0 ? "+" : ""}${best.semitoneShift}`;

      if (
        ranked[0].melody >= INTRO_SYNC_MELODY_MIN_SCORE &&
        (ranked.length < 2 ||
          ranked[0].melody - ranked[1].melody >= INTRO_SYNC_MELODY_MIN_MARGIN)
      ) {
        return {
          offsetMs: ranked[0].candidate.offsetMs,
          method: `melody${shift}`,
        };
      }

      // Corroboration. The margin gate exists to reject phrase aliases, and an
      // alias is by definition a *different* offset that scores nearly as
      // well, so when the melody's own pick is also the envelope ranking's
      // winner, two independent signals have agreed and the runner-up's
      // closeness says nothing about that agreement. (The aliasing cases the
      // gate was built for are exactly the ones where the two disagree: on
      // both Shintakarajima and Zankoku na Tenshi no Teeze the envelope
      // preferred the alias and only melody found the truth, so this never
      // fires there.) Without it a repetitive song can leave the pipeline with
      // both rankings pointing at the right offset and still fall through to
      // onset alignment: Piano Man scored -1480ms top on melody (1.22) *and*
      // top on envelope (0.43), was blocked by a 34s-away alias 0.29 behind on
      // melody and by MIN_MEAN_SCORE on envelope, and shipped the onset
      // guess - 1.3s late against a true offset of -1125ms.
      if (
        ranked[0].melody >= INTRO_SYNC_MELODY_MIN_SCORE &&
        ranked[0].candidate === candidates[0]
      ) {
        return {
          offsetMs: ranked[0].candidate.offsetMs,
          method: `melody${shift}+envelope`,
        };
      }
    }
  }

  // Envelope fallback. Candidates arrive separated, so the runner-up for
  // the ambiguity check is simply the next entry.
  const winner = candidates[0];
  if (winner.score < INTRO_SYNC_MIN_MEAN_SCORE) {
    return null;
  }
  const runnerUp = candidates[1];
  if (
    runnerUp &&
    winner.score - runnerUp.score < INTRO_SYNC_MIN_RUNNER_UP_MARGIN
  ) {
    return null;
  }
  return { offsetMs: winner.offsetMs, method: "correlation" };
}

// First window whose trailing smoothed RMS crosses a fraction of the
// head-region peak, i.e. where the music actually starts. The time before the
// track counts as silence, so the result can be slightly negative. Both tracks
// then lean early by the same amount and their difference is unaffected. Null
// if the track never rises above the floor (effectively silent). Robust across
// differing arrangements/mixes because it keys off "sound started", not
// waveform shape.
function detectMusicOnsetWindows(envelope: number[]): number | null {
  if (envelope.length === 0) return null;

  const windowMs = INTRO_SYNC_ENVELOPE_WINDOW_MS;
  const headWindows = Math.min(
    envelope.length,
    (INTRO_SYNC_ONSET_HEAD_SEC * 1000) / windowMs,
  );

  let peak = 0;
  for (let i = 0; i < headWindows; i++) {
    if (envelope[i] > peak) peak = envelope[i];
  }
  if (peak <= 0) return null;

  const threshold = peak * INTRO_SYNC_ONSET_THRESHOLD_FRAC;
  const smoothWindows = Math.max(
    1,
    Math.round(INTRO_SYNC_ONSET_SMOOTH_MS / windowMs),
  );

  let sum = 0;
  for (let i = 0; i < envelope.length; i++) {
    sum += envelope[i];
    if (i >= smoothWindows) sum -= envelope[i - smoothWindows];
    const avg = sum / smoothWindows;
    if (avg >= threshold) return i - smoothWindows + 1;
  }

  return null;
}

// Fallback for when cross-correlation is inconclusive: align the two tracks by
// where each one's music starts. Returns the signed offset in ms with the same
// convention as estimateVideoOffsetMs (positive: video has extra head material
// to trim; negative: karaoke does, so delay the video), or null if either
// onset can't be located or the gap exceeds the sane maximum.
function estimateOnsetOffsetMs(
  karaokeEnvelope: number[],
  videoEnvelope: number[],
): number | null {
  const karaokeOnset = detectMusicOnsetWindows(karaokeEnvelope);
  const videoOnset = detectMusicOnsetWindows(videoEnvelope);
  if (karaokeOnset === null || videoOnset === null) return null;

  const offsetMs = (videoOnset - karaokeOnset) * INTRO_SYNC_ENVELOPE_WINDOW_MS;
  if (Math.abs(offsetMs) > INTRO_SYNC_MAX_OFFSET_MS) return null;

  return offsetMs;
}

// What computeYoutubeIntroSync hands back to the compose pipeline: multiply
// the video's timestamps by videoStretchFactor (ffmpeg -itsscale, 1 = leave
// alone), then apply offsetMs (same sign convention as before: positive =
// trim the video head, negative = front-pad it).
interface IntroSyncMeasurement {
  offsetMs: number;
  videoStretchFactor: number;
}

interface DriftPeak {
  anchorMs: number;
  offsetMs: number;
  score: number;
}

// Weighted least-squares line through (anchorMs, offsetMs) points; null on a
// degenerate spread.
function fitOffsetLine(
  points: DriftPeak[],
): { slope: number; intercept: number } | null {
  let sumW = 0;
  let sumWX = 0;
  let sumWY = 0;
  let sumWXX = 0;
  let sumWXY = 0;
  for (const point of points) {
    sumW += point.score;
    sumWX += point.score * point.anchorMs;
    sumWY += point.score * point.offsetMs;
    sumWXX += point.score * point.anchorMs * point.anchorMs;
    sumWXY += point.score * point.anchorMs * point.offsetMs;
  }
  const denom = sumW * sumWXX - sumWX * sumWX;
  if (denom === 0) return null;
  const slope = (sumW * sumWXY - sumWX * sumWY) / denom;
  return { slope, intercept: (sumWY - slope * sumWX) / sumW };
}

// Measures linear tempo drift between the karaoke track and the video
// around an already-chosen offset. Anchors step through the WHOLE karaoke
// track (unlike candidate refinement's first-120s anchors, since a rate needs a
// long baseline). Three phases:
//
// 1. Collection (coarse envelope): each anchor keeps its top few separated
//    local correlation peaks inside a window around the seed offset that
//    widens with anchor position (drift accumulates; the seed itself may be
//    over a second off). ALL peaks are kept, not each anchor's argmax, since an
//    alias can outscore the honest peak at any single anchor.
// 2. Robust line selection: every pair of peaks with a long enough baseline
//    proposes a line; the line with the most inlier weight wins. Aliased
//    peaks are scattered or parallel, so they can't out-vote the true
//    track; on a non-drifting song the winning line comes from same-track
//    pairs and its slope lands under MIN_RATE (-> no stretch).
// 3. Refinement (fine envelope): each anchor re-votes within a small window
//    around the winning line, and a weighted least-squares fit of those
//    votes gives the final rate, gated on voter count, baseline span,
//    residual RMS, and rate bounds.
//
// Sign bookkeeping: with offset(k) = intercept + slope*k measured at
// karaoke time k, the video runs 1/(1+slope) times as fast as the karaoke,
// so its timestamps must be scaled by F = 1/(1+slope); after that stretch
// the remaining offset is constant at F*intercept (the drift-corrected
// head alignment).
async function measureVideoDriftAround(
  karaokeEnvelope: number[],
  videoEnvelope: number[],
  karaokeFineEnvelope: number[],
  videoFineEnvelope: number[],
  offsetMs: number,
): Promise<IntroSyncMeasurement | null> {
  const coarseMs = INTRO_SYNC_ENVELOPE_WINDOW_MS;
  const fineMs = INTRO_SYNC_FINE_WINDOW_MS;
  const coarseReference = (INTRO_SYNC_DRIFT_REFERENCE_SEC * 1000) / coarseMs;
  const fineReference = (INTRO_SYNC_DRIFT_REFERENCE_SEC * 1000) / fineMs;

  const anchorsMs: number[] = [];
  for (
    let anchorMs = INTRO_SYNC_FIRST_ANCHOR_SEC * 1000;
    anchorMs / fineMs + fineReference <= karaokeFineEnvelope.length;
    anchorMs += INTRO_SYNC_ANCHOR_STEP_SEC * 1000
  ) {
    anchorsMs.push(anchorMs);
  }

  // Phase 1: coarse peak collection.
  const peaks: DriftPeak[] = [];
  for (const anchorMs of anchorsMs) {
    await yieldAfterLongTurn();
    const anchorWindows = anchorMs / coarseMs;
    if (anchorWindows + coarseReference > karaokeEnvelope.length) continue;

    const halfSpanMs =
      INTRO_SYNC_DRIFT_SEED_TOLERANCE_MS +
      INTRO_SYNC_DRIFT_RATE_SCAN_BOUND * anchorMs;
    const firstProbe = Math.round((offsetMs - halfSpanMs) / coarseMs);
    const lastProbe = Math.round((offsetMs + halfSpanMs) / coarseMs);
    const scored: OffsetCandidate[] = [];
    for (let probe = firstProbe; probe <= lastProbe; probe++) {
      const videoStart = anchorWindows + probe;
      if (
        videoStart < 0 ||
        videoStart + coarseReference > videoEnvelope.length
      ) {
        continue;
      }
      scored.push({
        offsetMs: probe * coarseMs,
        score: pearsonCorrelationAt(
          karaokeEnvelope,
          anchorWindows,
          videoEnvelope,
          videoStart,
          coarseReference,
        ),
      });
    }
    scored.sort((a, b) => b.score - a.score);
    const kept: OffsetCandidate[] = [];
    for (const candidate of scored) {
      if (candidate.score < INTRO_SYNC_DRIFT_PEAK_FLOOR) break;
      if (kept.length >= INTRO_SYNC_DRIFT_PEAKS_PER_ANCHOR) break;
      if (
        kept.every(
          (k) =>
            Math.abs(k.offsetMs - candidate.offsetMs) >=
            INTRO_SYNC_DRIFT_PEAK_SEPARATION_MS,
        )
      ) {
        kept.push(candidate);
      }
    }
    for (const candidate of kept) {
      peaks.push({ anchorMs, ...candidate });
    }
  }

  // Phase 2: RANSAC line selection over the collected peaks.
  let bestLine: { slope: number; intercept: number } | null = null;
  let bestInlierWeight = 0;
  for (let i = 0; i < peaks.length; i++) {
    await yieldAfterLongTurn();
    for (let j = i + 1; j < peaks.length; j++) {
      const baseline = peaks[j].anchorMs - peaks[i].anchorMs;
      if (Math.abs(baseline) < INTRO_SYNC_DRIFT_MIN_BASELINE_MS) continue;
      const slope = (peaks[j].offsetMs - peaks[i].offsetMs) / baseline;
      if (Math.abs(slope) > INTRO_SYNC_DRIFT_MAX_RATE) continue;
      const intercept = peaks[i].offsetMs - slope * peaks[i].anchorMs;
      let inlierWeight = 0;
      for (const peak of peaks) {
        if (
          Math.abs(peak.offsetMs - (intercept + slope * peak.anchorMs)) <=
          INTRO_SYNC_DRIFT_INLIER_TOLERANCE_MS
        ) {
          inlierWeight += peak.score;
        }
      }
      if (inlierWeight > bestInlierWeight) {
        bestInlierWeight = inlierWeight;
        bestLine = { slope, intercept };
      }
    }
  }
  if (bestLine === null) return null;

  // Phase 3: fine refinement along the winning line.
  const voters: DriftPeak[] = [];
  for (const anchorMs of anchorsMs) {
    await yieldAfterLongTurn();
    const anchorWindows = anchorMs / fineMs;
    const predictedMs = bestLine.intercept + bestLine.slope * anchorMs;
    const firstProbe = Math.round(
      (predictedMs - INTRO_SYNC_DRIFT_FINE_TOLERANCE_MS) / fineMs,
    );
    const lastProbe = Math.round(
      (predictedMs + INTRO_SYNC_DRIFT_FINE_TOLERANCE_MS) / fineMs,
    );
    let best: OffsetCandidate | null = null;
    for (let probe = firstProbe; probe <= lastProbe; probe++) {
      const videoStart = anchorWindows + probe;
      if (
        videoStart < 0 ||
        videoStart + fineReference > videoFineEnvelope.length
      ) {
        continue;
      }
      const score = pearsonCorrelationAt(
        karaokeFineEnvelope,
        anchorWindows,
        videoFineEnvelope,
        videoStart,
        fineReference,
      );
      if (best === null || score > best.score) {
        best = { offsetMs: probe * fineMs, score };
      }
    }
    if (best !== null && best.score >= INTRO_SYNC_DRIFT_PEAK_FLOOR) {
      voters.push({ anchorMs, ...best });
    }
  }

  if (voters.length < INTRO_SYNC_DRIFT_MIN_VOTERS) return null;
  if (
    voters[voters.length - 1].anchorMs - voters[0].anchorMs <
    INTRO_SYNC_DRIFT_MIN_SPAN_MS
  ) {
    return null;
  }
  const fit = fitOffsetLine(voters);
  if (fit === null || Math.abs(fit.slope) > INTRO_SYNC_DRIFT_MAX_RATE) {
    return null;
  }

  let weightSum = 0;
  let residualSumSquares = 0;
  for (const voter of voters) {
    const residual =
      voter.offsetMs - (fit.intercept + fit.slope * voter.anchorMs);
    weightSum += voter.score;
    residualSumSquares += voter.score * residual * residual;
  }
  const residualRms = Math.sqrt(residualSumSquares / weightSum);
  if (residualRms > INTRO_SYNC_DRIFT_MAX_RESIDUAL_MS) {
    return null;
  }

  const videoStretchFactor = 1 / (1 + fit.slope);
  if (Math.abs(videoStretchFactor - 1) < INTRO_SYNC_DRIFT_MIN_RATE) {
    return null;
  }
  console.info(
    `measureVideoDriftAround: rate=${(fit.slope * 100).toFixed(3)}% stretch=${videoStretchFactor.toFixed(5)} voters=${voters.length} residualRms=${residualRms.toFixed(0)}ms`,
  );
  // A voter's offset is measured over a whole reference window, so it belongs
  // to the window's middle, while anchorMs is its start.
  const headOffsetMs =
    fit.intercept - fit.slope * ((INTRO_SYNC_DRIFT_REFERENCE_SEC * 1000) / 2);
  return {
    offsetMs: Math.round(videoStretchFactor * headOffsetMs),
    videoStretchFactor,
  };
}

// Evenly spaced sample of the guide melody spanning the whole song. The drift
// cross-check needs coverage at both ends (that's where a wrong rate has
// accumulated the most error) far more than it needs every note.
function sampleNotesAcrossSong(
  notes: GuideMelodyNote[],
  limit: number,
): GuideMelodyNote[] {
  if (notes.length <= limit) {
    return notes;
  }
  const stride = notes.length / limit;
  const sampled: GuideMelodyNote[] = [];
  for (let i = 0; i < limit; i++) {
    sampled.push(notes[Math.floor(i * stride)]);
  }
  return sampled;
}

// Cross-checks a proposed tempo stretch against the guide melody (see
// INTRO_SYNC_DRIFT_CHECK_*). Returns the constant offset to use instead when
// the melody clearly prefers one, or null to let the stretch stand.
//
// The drift model maps karaoke time t to video time t / F + intercept: the
// pipeline scales the video's timestamps by F and then applies a constant
// F * intercept, so intercept is the pre-stretch head alignment.
async function constantOffsetBeatingDrift(
  videoPcm: Float64Array,
  guideMelodyNotes: GuideMelodyNote[],
  seedOffsetMs: number,
  drift: IntroSyncMeasurement,
): Promise<number | null> {
  const notes = sampleNotesAcrossSong(
    guideMelodyNotes,
    INTRO_SYNC_DRIFT_CHECK_NOTES,
  );
  if (notes.length === 0) {
    return null;
  }

  // Same key search as melody selection. The seed may have come from onset
  // alignment, which never established a transposition.
  let semitoneShift = 0;
  let seedSalience: number | null = null;
  for (const shift of INTRO_SYNC_MELODY_TRANSPOSE_SEMIS) {
    const salience = await melodySalienceAt(
      videoPcm,
      notes,
      seedOffsetMs,
      shift,
    );
    if (
      salience !== null &&
      (seedSalience === null || salience > seedSalience)
    ) {
      seedSalience = salience;
      semitoneShift = shift;
    }
  }
  if (seedSalience === null) {
    return null;
  }

  let bestConstant: { offsetMs: number; salience: number } | null = null;
  for (
    let offsetMs = seedOffsetMs - INTRO_SYNC_DRIFT_CHECK_SEARCH_MS;
    offsetMs <= seedOffsetMs + INTRO_SYNC_DRIFT_CHECK_SEARCH_MS;
    offsetMs += INTRO_SYNC_DRIFT_CHECK_STEP_MS
  ) {
    const salience = await melodySalienceAt(
      videoPcm,
      notes,
      offsetMs,
      semitoneShift,
    );
    if (
      salience !== null &&
      (bestConstant === null || salience > bestConstant.salience)
    ) {
      bestConstant = { offsetMs, salience };
    }
  }
  if (bestConstant === null) {
    return null;
  }

  // The decision itself runs on every note, not the sample. A constant
  // offset's error is the same everywhere, but a wrong rate's grows through
  // the song, so the drift model's score depends on which notes get looked at.
  // Sampling swung it by 0.2 on Piano Man (1.11 over all 253 notes, 1.31
  // over 64 of them), enough to flip the verdict. Refining the offset on the
  // sample is fine; comparing the two models is not.
  const constantSalience = await melodySalienceAt(
    videoPcm,
    guideMelodyNotes,
    bestConstant.offsetMs,
    semitoneShift,
  );
  if (
    constantSalience === null ||
    constantSalience < INTRO_SYNC_MELODY_MIN_SCORE
  ) {
    return null;
  }

  const intercept = drift.offsetMs / drift.videoStretchFactor;
  const driftSalience = await melodySalienceUnderMap(
    videoPcm,
    guideMelodyNotes,
    (karaokeMs) => karaokeMs / drift.videoStretchFactor + intercept,
    semitoneShift,
  );
  if (
    driftSalience !== null &&
    constantSalience - driftSalience < INTRO_SYNC_DRIFT_CHECK_MIN_MARGIN
  ) {
    return null;
  }

  console.info(
    `constantOffsetBeatingDrift: rejecting stretch=${drift.videoStretchFactor.toFixed(5)} (melody ${driftSalience === null ? "n/a" : driftSalience.toFixed(3)}) for constant offsetMs=${bestConstant.offsetMs} (melody ${constantSalience.toFixed(3)}, semis ${semitoneShift})`,
  );
  return bestConstant.offsetMs;
}

// The one constant offset at which the video plays the whole guide melody, or
// null when there is no such offset or it is not clearly better than all others
// and than the current choice (see INTRO_SYNC_WHOLE_*). Unlike the candidate
// stages it is not limited to MAX_OFFSET, only by the video having to be long
// enough. currentScore is the current choice on the same measure.
async function findWholeMelodyOffset(
  videoPcm: Float64Array,
  notes: GuideMelodyNote[],
  current: IntroSyncMeasurement | null,
): Promise<(OffsetCandidate & { currentScore: number }) | null> {
  const frameMs = INTRO_SYNC_WHOLE_FRAME_MS;
  const frameSamples = (frameMs / 1000) * INTRO_SYNC_SAMPLE_RATE_HZ;
  const frameCount = Math.floor(videoPcm.length / frameSamples);
  const lastNoteEndMs = Math.max(...notes.map((note) => note.endMs));
  const maxOffsetMs = Math.max(
    INTRO_SYNC_MAX_OFFSET_MS,
    frameCount * frameMs - lastNoteEndMs,
  );
  const offsetCount =
    Math.floor((maxOffsetMs + INTRO_SYNC_MAX_OFFSET_MS) / frameMs) + 1;
  const partOf = (i: number) =>
    Math.floor((i * INTRO_SYNC_WHOLE_PARTS) / notes.length);
  const partCounts = new Array<number>(INTRO_SYNC_WHOLE_PARTS).fill(0);
  notes.forEach((_, i) => partCounts[partOf(i)]++);

  // Running total of the video's power at one pitch, so that the power of a
  // note at any offset is one subtraction.
  const totals = new Map<number, Float64Array>();
  const runningPowerAt = async (midi: number): Promise<Float64Array> => {
    let total = totals.get(midi);
    if (total === undefined) {
      total = new Float64Array(frameCount + 1);
      totals.set(midi, total);
      const freqHz = midiToHz(midi);
      if (freqHz < INTRO_SYNC_SAMPLE_RATE_HZ / 2) {
        for (let frame = 0; frame < frameCount; frame++) {
          if (frame % 100 === 0) await yieldAfterLongTurn();
          const start = frame * frameSamples;
          total[frame + 1] =
            total[frame] +
            goertzelPower(videoPcm, start, start + frameSamples, freqHz);
        }
      }
    }
    return total;
  };

  // Whether each part of the song has the melody at offset k, and has it there
  // rather than somewhat earlier or later.
  const wanderFrames = INTRO_SYNC_WHOLE_MAX_WANDER_MS / frameMs;
  const nearbyFrames = INTRO_SYNC_DRIFT_TOLERANCE_MS / frameMs;
  const everyPartMatches = (partSums: Float64Array[], k: number) =>
    partSums.every((sums, part) => {
      if (sums[k] < INTRO_SYNC_WHOLE_MIN_PART_SCORE * partCounts[part]) {
        return false;
      }
      for (let away = wanderFrames + 1; away <= nearbyFrames; away++) {
        if (sums[k - away] > sums[k] || sums[k + away] > sums[k]) return false;
      }
      return true;
    });

  const scored: (OffsetCandidate & { everyPart: boolean })[] = [];
  let currentScore = 0;
  for (const shift of INTRO_SYNC_MELODY_TRANSPOSE_SEMIS) {
    const counts = new Uint32Array(offsetCount);
    const partSums = partCounts.map(() => new Float64Array(offsetCount));
    let currentSum = 0;
    let currentCount = 0;
    for (let i = 0; i < notes.length; i++) {
      const midi = notes[i].midi + shift;
      const on = [await runningPowerAt(midi), await runningPowerAt(midi + 12)];
      const off: Float64Array[] = [];
      for (const semis of [-2.5, -1.5, 1.5, 2.5, 9.5, 10.5, 13.5, 14.5]) {
        off.push(await runningPowerAt(midi + semis));
      }
      await yieldAfterLongTurn();
      const salienceBetween = (start: number, end: number) => {
        const onPower = Math.max(
          on[0][end] - on[0][start],
          on[1][end] - on[1][start],
        );
        let offPower = 0;
        for (const total of off) offPower += total[end] - total[start];
        return Math.log10((onPower + 1e-9) / (offPower / off.length + 1e-9));
      };

      const { startMs, endMs } = notes[i];
      const frames = Math.max(1, Math.round((endMs - startMs) / frameMs));
      const firstFrame = Math.round(
        (startMs - INTRO_SYNC_MAX_OFFSET_MS) / frameMs,
      );
      const sums = partSums[partOf(i)];
      // A note outside the video adds nothing, which counts against its part.
      const last = Math.min(offsetCount - 1, frameCount - frames - firstFrame);
      for (let k = Math.max(0, -firstFrame); k <= last; k++) {
        sums[k] += salienceBetween(firstFrame + k, firstFrame + k + frames);
        counts[k]++;
      }

      if (current !== null) {
        const start = Math.round(
          (startMs + current.offsetMs) / current.videoStretchFactor / frameMs,
        );
        if (start >= 0 && start + frames <= frameCount) {
          currentSum += salienceBetween(start, start + frames);
          currentCount++;
        }
      }
    }
    if (currentCount >= notes.length / 2) {
      currentScore = Math.max(currentScore, currentSum / currentCount);
    }
    for (let k = 0; k < offsetCount; k++) {
      if (counts[k] < notes.length / 2) continue;
      scored.push({
        offsetMs: k * frameMs - INTRO_SYNC_MAX_OFFSET_MS,
        score: partSums.reduce((acc, sums) => acc + sums[k], 0) / counts[k],
        everyPart: everyPartMatches(partSums, k),
      });
    }
  }

  await yieldAfterLongTurn();
  let winner = scored[0];
  for (const entry of scored) {
    if (entry.score > winner.score) winner = entry;
  }
  if (
    winner === undefined ||
    !winner.everyPart ||
    winner.score < INTRO_SYNC_WHOLE_MIN_SCORE ||
    winner.score - currentScore < INTRO_SYNC_WHOLE_MIN_MARGIN ||
    scored.some(
      (other) =>
        Math.abs(other.offsetMs - winner.offsetMs) >
          INTRO_SYNC_RUNNER_UP_SEPARATION_MS &&
        winner.score - other.score < INTRO_SYNC_WHOLE_MIN_MARGIN,
    )
  ) {
    return null;
  }
  return { offsetMs: winner.offsetMs, score: winner.score, currentScore };
}

// Estimates how a YouTube video's audio lines up with the Joysound karaoke
// track: a signed head offset (ms) plus a timestamp stretch factor for
// speed-shifted uploads. offsetMs positive: the video has extra head
// material that should be trimmed. Negative: the karaoke track has extra
// head material, so the video should be delayed. Null: no confident
// estimate.
//
// videoFilename is the MV yt-dlp already downloaded (audio included, see the
// "-f bv+ba/b" fetch): reading its audio off disk keeps this to zero extra
// YouTube requests, instead of a second "-f ba" extraction that doubled
// request volume per song and contributed to HTTP 429s.
//
// guideMelodyNotes (when available, i.e. the song has a usable guide
// melody channel) powers the melody-salience candidate selection; without
// it, selection falls back to envelope correlation alone.
export async function computeYoutubeIntroSync(
  oggBuffer: Buffer,
  videoFilename: string,
  guideMelodyNotes: GuideMelodyNote[] | null = null,
): Promise<IntroSyncMeasurement | null> {
  try {
    const [videoPcm, karaokePcm] = await Promise.all([
      decodeToPcm(videoFilename, INTRO_SYNC_MAX_DECODE_SEC),
      decodeToPcm(oggBuffer, INTRO_SYNC_MAX_DECODE_SEC),
    ]);

    const karaokeEnvelope = await computeRmsEnvelope(
      karaokePcm,
      INTRO_SYNC_ENVELOPE_WINDOW_MS,
    );
    const videoEnvelope = await computeRmsEnvelope(
      videoPcm,
      INTRO_SYNC_ENVELOPE_WINDOW_MS,
    );
    const karaokeFineEnvelope = await computeRmsEnvelope(
      karaokePcm,
      INTRO_SYNC_FINE_WINDOW_MS,
    );
    const videoFineEnvelope = await computeRmsEnvelope(
      videoPcm,
      INTRO_SYNC_FINE_WINDOW_MS,
    );

    // Cross-correlation generates the candidates: it can see through a loud
    // non-musical intro (spoken bit, ambient) that would fool onset
    // detection. Melody salience picks among them when it can. When neither
    // is conclusive (common on karaoke re-recordings, which need not
    // envelope-correlate with the original master at all), aligning where
    // the music starts is far more reliable than the old end-together guess
    // (which desynced already-aligned songs).
    const candidates = await estimateVideoOffsetCandidates(
      karaokeEnvelope,
      videoEnvelope,
      karaokeFineEnvelope,
      videoFineEnvelope,
    );

    // Melody probing wants the raw samples, not the envelope.
    const videoSamples = new Float64Array(Math.floor(videoPcm.length / 2));
    for (let i = 0; i < videoSamples.length; i++) {
      if (i % INTRO_SYNC_SAMPLE_RATE_HZ === 0) await yieldAfterLongTurn();
      videoSamples[i] = videoPcm.readInt16LE(i * 2);
    }

    const choice = await chooseVideoOffset(
      candidates,
      videoSamples,
      guideMelodyNotes,
    );
    let offsetMs: number | null;
    let method: string;
    if (choice !== null) {
      offsetMs = choice.offsetMs;
      method = choice.method;
    } else {
      offsetMs = estimateOnsetOffsetMs(karaokeEnvelope, videoEnvelope);
      method = "onset";
    }

    // Whatever picked the offset, check whether the video's tempo even
    // matches the karaoke's before trusting it as a constant. A
    // speed-shifted upload drifts steadily and the drift fit both proves it
    // and corrects the head offset for the stretch that will cancel it.
    let measurement: IntroSyncMeasurement | null = null;
    if (offsetMs !== null) {
      const drift = await measureVideoDriftAround(
        karaokeEnvelope,
        videoEnvelope,
        karaokeFineEnvelope,
        videoFineEnvelope,
        offsetMs,
      );
      // A drift fit is a claim that no constant offset works; check it against
      // the guide melody before rescaling the whole video on the strength of
      // envelope peaks alone.
      const constantOffsetMs =
        drift !== null &&
        guideMelodyNotes !== null &&
        guideMelodyNotes.length > 0
          ? await constantOffsetBeatingDrift(
              videoSamples,
              guideMelodyNotes,
              offsetMs,
              drift,
            )
          : null;
      if (constantOffsetMs !== null) {
        measurement = { offsetMs: constantOffsetMs, videoStretchFactor: 1 };
        method = `${method}+melody-constant`;
      } else {
        measurement = drift ?? { offsetMs, videoStretchFactor: 1 };
      }
    }

    // The melody of the whole song overrules all of the above, but only where
    // the two disagree about which part of the video is the song. Within
    // RUNNER_UP_SEPARATION at mid-song they mean the same alignment, and the
    // measurement above is the finer one and knows about drift.
    if (guideMelodyNotes !== null && guideMelodyNotes.length > 0) {
      const whole = await findWholeMelodyOffset(
        videoSamples,
        guideMelodyNotes,
        measurement,
      );
      const midMs =
        guideMelodyNotes[Math.floor(guideMelodyNotes.length / 2)].startMs;
      if (
        whole !== null &&
        (measurement === null ||
          Math.abs(
            (midMs + measurement.offsetMs) / measurement.videoStretchFactor -
              (midMs + whole.offsetMs),
          ) > INTRO_SYNC_RUNNER_UP_SEPARATION_MS)
      ) {
        const voters = (
          await anchorFinePeaksAround(
            karaokeFineEnvelope,
            videoFineEnvelope,
            anchorPositionsMs(karaokeEnvelope),
            whole.offsetMs,
          )
        ).filter((peak) => peak.score >= INTRO_SYNC_PEAK_VOTE_FLOOR);
        const votedMs =
          voters.length > 0 ? weightedMedianOffsetMs(voters) : whole.offsetMs;
        const wholeOffsetMs =
          Math.abs(votedMs - whole.offsetMs) <= INTRO_SYNC_WHOLE_MAX_WANDER_MS
            ? votedMs
            : whole.offsetMs;
        console.info(
          `computeYoutubeIntroSync: whole melody puts the song at offsetMs=${wholeOffsetMs} (melody ${whole.score.toFixed(3)}) instead of ${measurement === null ? "no estimate" : `offsetMs=${measurement.offsetMs} stretch=${measurement.videoStretchFactor.toFixed(5)} (melody ${whole.currentScore.toFixed(3)}, ${method})`}`,
        );
        measurement = { offsetMs: wholeOffsetMs, videoStretchFactor: 1 };
        method = "whole-melody";
      }
    }

    console.info(
      `computeYoutubeIntroSync: video=${videoFilename} method=${method} offsetMs=${measurement === null ? "no confident estimate" : measurement.offsetMs} stretch=${measurement === null ? "-" : measurement.videoStretchFactor.toFixed(5)}`,
    );

    return measurement;
  } catch (e) {
    console.error(
      `computeYoutubeIntroSync failed for video ${videoFilename}: ${e}`,
    );
    return null;
  }
}

// Rescales the downloaded MV's video timestamps by stretchFactor (>1 slows
// it down) so its tempo matches the karaoke track, a copy-codec -itsscale
// remux, no re-encode. Runs before compose, so the usual trim/pad logic
// then operates on an already-tempo-matched video. The MV's own audio
// track is dropped here: intro-sync (the only consumer) has already read
// it, scaling its timestamps without resampling would corrupt it, and the
// composite's audio is the JOYSOUND ogg anyway.
function stretchJoysoundVideoPromise(
  songId: string,
  tempFilename: string,
  stretchFactor: number,
  ffmpegLogFilename: string,
): Promise<number> {
  const stretchedFilename = `${tempFilename}.stretched`;

  return new Promise((resolve, reject) => {
    const ffmpegArgs = [
      "-itsscale",
      stretchFactor.toFixed(6),
      "-i",
      tempFilename,
      "-map",
      "0:v:0",
      "-c",
      "copy",
      "-movflags",
      "faststart",
      "-f",
      "mp4",
      "-y",
      stretchedFilename,
    ];

    const onExit = (code: number, signal: number) => {
      if (code === 0) {
        // Runs on an event-emitter callback: an uncaught throw here is an
        // uncaughtException, which kills the whole app rather than just this
        // song's download.
        try {
          fs.unlinkSync(tempFilename);
          fs.renameSync(stretchedFilename, tempFilename);
        } catch (e) {
          reject(e);
          return;
        }

        resolve(code);
      } else {
        console.error(
          `Error stretching Joysound video with ID ${songId}: code=${code}, signal=${signal}, log=${ffmpegLogFilename}`,
        );

        reject(code);
      }
    };

    makeJoysoundFFmpegCall(
      songId,
      ffmpegArgs,
      ffmpegLogFilename,
      null,
      onExit,
      null,
    );
  });
}

function composeJoysoundVideoPromise(
  songId: string,
  telopBuffer: Buffer,
  oggBuffer: Buffer,
  tempFilename: string,
  videoFilename: string,
  ffmpegLogFilename: string,
  // Signed video-vs-karaoke offset (only meaningful when tempFilename is a
  // downloaded YouTube video). Positive: the video has that much extra head
  // material, so trim it off here with -ss and the visuals aren't out of sync
  // with the karaoke audio track. Negative: the karaoke track has extra head
  // material instead; the caller delays the video afterwards via
  // padJoysoundVideoPromise, so here it just plays from the top. Null: no
  // confident measurement (JOYSOUND default video, or all detection failed).
  introOffsetMs: number | null = null,
): Promise<JoysoundVideoData> {
  return new Promise((resolve, reject) => {
    let videoPlaytime = 0;

    // The video comes from the MV (input 0) and the audio from the JOYSOUND
    // ogg on stdin (input 1), so always map both explicitly. The MV now carries
    // its own audio track (the "-f bv+ba/b" fetch that intro-sync reads), so
    // ffmpeg's default stream selection would have two audio streams to
    // choose between; it happens to prefer the ogg for having more channels
    // (3.0 vs stereo), but silently depending on that would be one codec
    // change away from compositing the MV's vocals over the karaoke.
    const streamMapArgs = ["-map", "0:v:0", "-map", "1:a:0"];

    // With a measured offset, the heads are aligned and the video plays
    // through exactly once, capped at the song length: the MV runs its full
    // course, including its outro, and the player holds the last frame for
    // whatever karaoke tail it doesn't cover. Looping instead would restart
    // the MV over the final seconds. Without a measurement the head alignment
    // can't be trusted, so it falls back to loop-to-fill (a possibly-short
    // default video shouldn't freeze on one frame for the whole song).
    const ffmpegArgs =
      introOffsetMs !== null
        ? [
            ...(introOffsetMs > 0
              ? ["-ss", (introOffsetMs / 1000).toFixed(2)]
              : []),
            "-i",
            tempFilename,
            "-i",
            "-",
            ...streamMapArgs,
            "-c",
            "copy",
            "-t",
            `${getJoysoundOggPlaytime(oggBuffer)}ms`,
            "-movflags",
            "faststart",
            "-f",
            "mp4",
            "-y",
            videoFilename,
          ]
        : [
            "-stream_loop",
            "-1",
            "-i",
            tempFilename,
            "-i",
            "-",
            ...streamMapArgs,
            "-c",
            "copy",
            "-shortest",
            "-movflags",
            "faststart",
            "-f",
            "mp4",
            "-y",
            videoFilename,
          ];

    const onStderrData = (ffmpegData: Buffer) => {
      const ffmpegLog = ffmpegData.toString();

      const durationMatchData = ffmpegLog.match(
        /Duration:\s*(\d+):(\d+):(\d+)\.(\d+)/,
      );

      // XXX: assumes the video duration always comes first
      if (durationMatchData && videoPlaytime === 0) {
        videoPlaytime += parseInt(durationMatchData[1], 10) * 3600;
        videoPlaytime += parseInt(durationMatchData[2], 10) * 60;
        videoPlaytime += parseInt(durationMatchData[3], 10);
        videoPlaytime =
          videoPlaytime * 1000 + parseInt(durationMatchData[4], 10) * 10;
      }
    };

    const onExit = (code: number, signal: number) => {
      // Runs on an event-emitter callback: an uncaught throw here is an
      // uncaughtException, which kills the whole app rather than just this
      // song's download.
      try {
        fs.unlinkSync(tempFilename);
      } catch (e) {
        reject(e);
        return;
      }

      if (code === 0) {
        // Malformed telop data throws here.
        try {
          const metadata: JoysoundVideoData = {
            songDuration: getSongDuration(toArrayBuffer(telopBuffer)) * 1000,
            songPlaytime: getJoysoundOggPlaytime(oggBuffer),
            songId,
            oggBuffer,
            videoPlaytime,
          };

          resolve(metadata);
        } catch (e) {
          reject(e);
        }
      } else {
        console.error(
          `Error downloading Joysound video with ID ${songId}: code=${code}, signal=${signal}, log=${ffmpegLogFilename}`,
        );

        reject(code);
      }
    };

    makeJoysoundFFmpegCall(
      songId,
      ffmpegArgs,
      ffmpegLogFilename,
      onStderrData,
      onExit,
      oggBuffer,
    );
  });
}

// Runs one ffmpeg step of the Joysound pad pipeline, rejecting with the exit
// code on failure. padJoysoundVideoPromise's five steps all wrapped an
// identical makeJoysoundFFmpegCall/onExit pair around different args.
function runJoysoundFFmpegStep(
  songId: string,
  ffmpegArgs: string[],
  ffmpegLogFilename: string,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const onExit = (code: number, signal: number) => {
      if (code === 0) {
        resolve(code);
      } else {
        console.error(
          `Error downloading Joysound video with ID ${songId}: code=${code}, signal=${signal}, log=${ffmpegLogFilename}`,
        );

        reject(code);
      }
    };

    makeJoysoundFFmpegCall(
      songId,
      ffmpegArgs,
      ffmpegLogFilename,
      null,
      onExit,
      null,
    );
  });
}

function padJoysoundVideoPromise(
  data: JoysoundVideoData,
  videoFilename: string,
  ffmpegLogFilename: string,
  // When set, front-pad the video by exactly this many ms (a measured
  // karaoke-has-extra-head-material delay from computeYoutubeIntroSync)
  // instead of the legacy heuristic of assuming the video and song should
  // end together.
  overridePadMs: number | null = null,
): Promise<number> {
  const videoBaseFilename = videoFilename.substr(0, videoFilename.length - 4);

  const videoNoSoundFilename = videoBaseFilename + "-no-sound.mp4";
  const videoPadFrameFilename = videoBaseFilename + "-pad-1f.mp4";
  const videoPadFilename = videoBaseFilename + "-pad.mp4";
  const videoConcatFilename = videoBaseFilename + "-concat.mp4";
  const videoTempFilename = videoBaseFilename + "-temp.mp4";
  const videoOutFilename = videoBaseFilename + "-out.mp4";
  const videoListFilename = videoBaseFilename + "-list.txt";

  return runJoysoundFFmpegStep(
    data.songId,
    ["-i", videoFilename, "-c", "copy", "-an", "-y", videoNoSoundFilename],
    ffmpegLogFilename,
  )
    .then(() =>
      runJoysoundFFmpegStep(
        data.songId,
        [
          "-i",
          videoNoSoundFilename,
          "-frames:v",
          "1",
          "-c:v",
          "copy",
          "-an",
          "-y",
          videoPadFrameFilename,
        ],
        ffmpegLogFilename,
      ),
    )
    .then(() => {
      const offset =
        overridePadMs !== null
          ? overridePadMs
          : Math.max(data.songPlaytime - data.videoPlaytime, 0);

      return runJoysoundFFmpegStep(
        data.songId,
        [
          "-stream_loop",
          "-1",
          "-i",
          videoPadFrameFilename,
          "-c",
          "copy",
          // With -c copy, -t cuts on decode time, which runs behind display
          // time when there are B-frames, so the pad came out a few frames
          // long. Drop by display time, and let -t only end the loop.
          "-bsf:v",
          `noise=drop=gte(pts*tb\\,${offset / 1000})`,
          "-t",
          `${offset + 1000}ms`,
          "-y",
          videoPadFilename,
        ],
        ffmpegLogFilename,
      );
    })
    .then(() => {
      // The temp path can hold an apostrophe (a Windows user name), which the
      // concat list has to escape.
      const listFile = [videoPadFilename, videoNoSoundFilename]
        .map(
          (name) => `file '${name.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`,
        )
        .join("\n");

      fs.writeFileSync(videoListFilename, listFile);

      return runJoysoundFFmpegStep(
        data.songId,
        [
          "-f",
          "concat",
          "-safe",
          "0",
          "-i",
          videoListFilename,
          "-c",
          "copy",
          "-y",
          videoConcatFilename,
        ],
        ffmpegLogFilename,
      );
    })
    .then(() =>
      runJoysoundFFmpegStep(
        data.songId,
        [
          "-i",
          videoFilename,
          "-i",
          videoConcatFilename,
          "-map",
          "0:a",
          "-map",
          "1:v",
          "-c",
          "copy",
          // With a measured pad the video usually doesn't span the whole
          // song, so cap at the song length instead of truncating the audio
          // to the video (-shortest); the player holds the last frame for
          // whatever the video doesn't cover.
          ...(overridePadMs !== null
            ? ["-t", `${data.songPlaytime}ms`]
            : ["-shortest"]),
          "-y",
          videoOutFilename,
        ],
        ffmpegLogFilename,
      ),
    )
    .then((code) => {
      fs.renameSync(videoFilename, videoTempFilename);
      fs.renameSync(videoOutFilename, videoFilename);

      // Best-effort past this point: the renames above already landed the
      // correct result at videoFilename, so a leftover intermediate is disk
      // clutter, not a reason to discard a valid composite.
      for (const filename of [
        videoNoSoundFilename,
        videoPadFrameFilename,
        videoPadFilename,
        videoTempFilename,
        videoConcatFilename,
        videoListFilename,
      ]) {
        try {
          fs.unlinkSync(filename);
        } catch (e) {
          console.error(
            `Failed cleaning up pad intermediate ${filename} for ${data.songId}`,
            e,
          );
        }
      }

      return code;
    })
    .catch((error) => {
      // A step failing before the renames above leaves videoFilename as the
      // pre-pad composite, which is not the finished file
      // downloadJoysoundData's "already exists" check expects, and the
      // intermediates created so far have no other cleanup path. Remove both,
      // or a later request resumes the cached-but-unpadded file, and this
      // pipeline leaks an intermediate file per failed attempt.
      for (const filename of [
        videoNoSoundFilename,
        videoPadFrameFilename,
        videoPadFilename,
        videoTempFilename,
        videoOutFilename,
        videoConcatFilename,
        videoListFilename,
        videoFilename,
      ]) {
        if (fs.existsSync(filename)) {
          fs.unlinkSync(filename);
        }
      }

      throw error;
    });
}

// About 25 seconds of retries. While they run, the song takes up one of its
// singer's queue slots and pressing the button again does nothing. The default
// would keep that up for ~17 minutes with JOYSOUND down.
const JOYSOUND_RETRY_OPTIONS = { retries: 5, maxTimeout: 10000 };

export function downloadJoysoundData(
  downloadQueue: DownloadQueueItem[],
  userIdentity: UserIdentity,
  joysoundApi: JoysoundAPI,
  queueItem: JoysoundQueueItem,
  pushToHead: boolean,
  pushSongToQueue: (
    queueItem: JoysoundQueueItem,
    pushToHead: boolean,
  ) => QueueSongResult,
): void {
  if (!fs.existsSync(TEMP_FOLDER)) {
    fs.mkdirSync(TEMP_FOLDER);
  }

  const songId = queueItem.songId;
  // The song page sends "" for no video.
  const youtubeVideoId = queueItem.youtubeVideoId || null;

  // Older queue items (and older remocon clients) don't carry the flag;
  // treat anything but an explicit false as enabled.
  const syncEnabled = queueItem.youtubeVideoSyncEnabled !== false;

  const writeBasePath = `${TEMP_FOLDER}/joysound-${songId}`;

  const telopFilename = `${writeBasePath}.joy_02`;
  const videoFilename = `${TEMP_FOLDER}/${joysoundVideoFilename(songId, youtubeVideoId, syncEnabled)}`;
  const ffmpegLogFilename = `${writeBasePath}.log`;

  const tempFilename = `${videoFilename}.tmp`;
  // The composite is built under this name and renamed when it is finished.
  // A file at videoFilename counts as done from then on, so a failed compose or
  // a quit partway through must not leave one there.
  const workFilename = `${tempFilename}.composed.mp4`;

  const progressKey = downloadKey(0, songId, youtubeVideoId);
  failedDownloads.delete(progressKey);
  defaultVideoFallbacks.delete(progressKey);

  const downloadQueueItem: DownloadQueueItem = {
    downloadType: 0,
    userIdentity,
    songId,
    suffix: youtubeVideoId,
    progress: 0.0,
  };

  // A pipeline for this exact song+video is already in flight (its
  // download-queue entry lives until the song is pushed to the queue). When it
  // is done, this starts again and finds the finished file, or makes its own if
  // the two differ on video sync. If the YouTube video failed, it would fail
  // again, so this goes straight to the default one. A finished file needs no
  // waiting: the pipeline in flight is then for the other sync setting.
  if (
    !fs.existsSync(videoFilename) &&
    downloadQueue.some((item) => isSameDownload(item, downloadQueueItem))
  ) {
    waitForDownload(downloadQueue, downloadQueueItem, (succeeded) => {
      if (!succeeded && !youtubeVideoId) return;

      downloadJoysoundData(
        downloadQueue,
        userIdentity,
        joysoundApi,
        succeeded ? queueItem : { ...queueItem, youtubeVideoId: null },
        pushToHead,
        pushSongToQueue,
      );
    });

    return;
  }

  if (fs.existsSync(videoFilename)) {
    console.info(`${videoFilename} already exists, not redownloading`);

    if (fs.existsSync(telopFilename)) {
      const telopBuffer = fs.readFileSync(telopFilename);

      queueItem = {
        ...queueItem,
        playtime: getSongDuration(toArrayBuffer(telopBuffer)),
      };

      // The composited video's audio stream is the ogg (copied), so it can
      // seed guide-melody extraction when the melody cache is missing (e.g.
      // songs downloaded before this feature existed).
      ensureJoysoundGuideMelody(songId, { mediaFilename: videoFilename });

      pushSongToQueue(queueItem, pushToHead);
      return;
    } else {
      console.error(
        `${videoFilename} already exists, but ${telopFilename} does not.`,
      );

      fs.unlinkSync(videoFilename);
    }
  }

  if (fs.existsSync(tempFilename)) {
    console.error(`${tempFilename} exists but was not in the download queue.`);

    deleteTempFiles(path.basename(videoFilename, ".mp4"));
  }

  fs.closeSync(fs.openSync(tempFilename, "w"));

  downloadQueue.push(downloadQueueItem);

  const songDataPromise = joysoundApi.getSongRawData(
    songId,
    JOYSOUND_RETRY_OPTIONS,
  );

  let videoDataPromise;

  if (queueItem.youtubeVideoId) {
    // YouTube intermittently rejects a format or throttles a request; one
    // retry rescues most of those before the catch below gives up and falls
    // back to the song's default video. A rate-limit / bot-wall answers the
    // same way regardless of retry count, so retrying it can't succeed; it
    // only spends more of the quota that caused the wall. Back off briefly
    // first so the retry doesn't hit YouTube again immediately.
    videoDataPromise = downloadJoysoundYoutubeVideoPromise(
      songId,
      queueItem.youtubeVideoId,
      downloadQueue,
      downloadQueueItem,
      tempFilename,
    ).catch((e: YoutubeDownloadFailure) => {
      if (e && e.rateLimited) {
        console.error(
          `Joysound YouTube video download for ${queueItem.youtubeVideoId} was rate-limited/bot-walled; not retrying: ${e}`,
        );

        throw e;
      }

      // The song's own data couldn't be fetched, so this attempt was already
      // given up on while the video was still downloading.
      if (!downloadQueue.includes(downloadQueueItem)) throw e;

      console.error(
        `Joysound YouTube video download failed for ${queueItem.youtubeVideoId}, retrying once after ${YOUTUBE_RETRY_BACKOFF_MS}ms: ${e}`,
      );

      return new Promise((resolve) =>
        setTimeout(resolve, YOUTUBE_RETRY_BACKOFF_MS),
      ).then(() =>
        downloadJoysoundYoutubeVideoPromise(
          songId,
          queueItem.youtubeVideoId!,
          downloadQueue,
          downloadQueueItem,
          tempFilename,
        ),
      );
    });
  } else {
    videoDataPromise = joysoundApi
      .getMovieUrls(songId, JOYSOUND_RETRY_OPTIONS)
      .then((data) => {
        const videoUrl = data.movie.mov1;

        return downloadJoysoundVideoPromise(
          songId,
          videoUrl,
          downloadQueue,
          downloadQueueItem,
          tempFilename,
          ffmpegLogFilename,
        );
      });
  }

  // Video-vs-karaoke sync measurement (head offset + tempo stretch); null
  // when no confident estimate (see computeYoutubeIntroSync). Captured for
  // the stretch step and the post-compose pad decision. Chained after the
  // video download because it reads the MV's audio straight out of the file
  // that download produced, with no second trip to YouTube.
  let measuredIntroSync: IntroSyncMeasurement | null = null;

  const introSyncPromise: Promise<IntroSyncMeasurement | null> =
    queueItem.youtubeVideoId && syncEnabled
      ? Promise.all([videoDataPromise, songDataPromise]).then(
          async ([, raw]) => {
            const oggBuffer = decodeJoysoundBase64Field(raw.ogg);
            // The guide melody powers intro-sync's melody-salience candidate
            // selection (and the piano roll needs it anyway): kick off (or
            // reuse) the extraction and wait for its notes.
            ensureJoysoundGuideMelody(songId, { oggBuffer });
            const scoringData = await getJoysoundScoringData(songId);
            return computeYoutubeIntroSync(
              oggBuffer,
              tempFilename,
              scoringData === null ? null : parseScoringData(scoringData),
            );
          },
        )
      : Promise.resolve(null);

  console.info(`Downloading Joysound video to ${videoFilename}`);

  Promise.all([videoDataPromise, songDataPromise, introSyncPromise])
    .then((values) => {
      const joysoundSongRawData = values[1];
      measuredIntroSync = values[2];

      const telopBuffer = decodeJoysoundBase64Field(joysoundSongRawData.telop);
      const oggBuffer = decodeJoysoundBase64Field(joysoundSongRawData.ogg);

      if (!fs.existsSync(telopFilename)) {
        writeFileAtomic(telopFilename, telopBuffer);
      }

      ensureJoysoundGuideMelody(songId, { oggBuffer });

      // A speed-shifted MV gets its timestamps rescaled to the karaoke's
      // tempo first; the offset already accounts for the stretch.
      const stretchPromise =
        measuredIntroSync !== null && measuredIntroSync.videoStretchFactor !== 1
          ? stretchJoysoundVideoPromise(
              songId,
              tempFilename,
              measuredIntroSync.videoStretchFactor,
              ffmpegLogFilename,
            )
          : Promise.resolve(0);

      return stretchPromise.then(() =>
        composeJoysoundVideoPromise(
          songId,
          telopBuffer,
          oggBuffer,
          tempFilename,
          workFilename,
          ffmpegLogFilename,
          measuredIntroSync === null ? null : measuredIntroSync.offsetMs,
        ),
      );
    })
    .then((data) => {
      queueItem = {
        ...queueItem,
        playtime: Math.floor(data.songPlaytime / 1000),
      };

      if (
        queueItem.youtubeVideoId &&
        measuredIntroSync !== null &&
        measuredIntroSync.offsetMs < 0
      ) {
        // The karaoke track has extra head material (e.g. a count-off, or a
        // longer intro than the original recording): delay the video by the
        // measured amount so its music lands with the karaoke's.
        return padJoysoundVideoPromise(
          data,
          workFilename,
          ffmpegLogFilename,
          -measuredIntroSync.offsetMs,
        );
      }

      // Positive / null offsets need no post-compose step: compose already
      // trimmed the video head (-ss) or left the heads aligned, and holds the
      // last frame for any uncovered tail. There is no "assume video and song
      // end together" pad here anymore: it shifted the whole video several
      // seconds late, desyncing songs whose heads were already aligned.
    })
    .then(() => {
      fs.renameSync(workFilename, videoFilename);

      // The download-queue entry lives until the song actually lands in the
      // queue: it's what hasMaxSongsInQueue and the in-flight guard at the
      // top of this function consult, and removing it when the raw download
      // finished, with 30-60s of intro-sync + compositing still to go,
      // opened a window where a second press of the queue button wiped the
      // in-flight pipeline's temp files and double-queued the song.
      removeVideoDownloadFromQueue(downloadQueue, downloadQueueItem);

      pushSongToQueue(queueItem, pushToHead);
      finishWaitingDownloads(downloadQueue, downloadQueueItem, true);
    })
    .catch((error) => {
      console.error(
        `Failed to prepare video for song ${songId} (youtubeVideoId=${queueItem.youtubeVideoId}): ${error}`,
      );

      removeVideoDownloadFromQueue(downloadQueue, downloadQueueItem);

      removeTempFile(tempFilename);
      removeTempFile(workFilename);

      // A custom YouTube background video is a nice-to-have. If fetching
      // or compositing it fails for any reason, don't leave the queue
      // request hanging forever. Fall back to the song's default video
      // instead of failing the whole queue attempt.
      if (queueItem.youtubeVideoId) {
        console.info(
          `Falling back to the default Joysound video for song ${songId}`,
        );
        defaultVideoFallbacks.add(progressKey);

        downloadJoysoundData(
          downloadQueue,
          userIdentity,
          joysoundApi,
          { ...queueItem, youtubeVideoId: null },
          pushToHead,
          pushSongToQueue,
        );
      } else {
        failedDownloads.add(progressKey);
      }

      finishWaitingDownloads(downloadQueue, downloadQueueItem, false);
    })
    // Starting the fallback can throw too, and a rejection that nothing
    // catches exits the app.
    .catch((error) => {
      console.error(
        `Failed falling back to the default video for song ${songId}`,
        error,
      );
      failedDownloads.add(progressKey);
      finishWaitingDownloads(downloadQueue, downloadQueueItem, false);
    });
}

export function downloadYoutubeVideo(
  downloadQueue: DownloadQueueItem[],
  userIdentity: UserIdentity,
  videoId: string,
  captionCode: string | null,
  onComplete: () => any,
): void {
  const progressKey = downloadKey(1, videoId, null);
  failedDownloads.delete(progressKey);

  // The captions are optional, so a problem with them must not fail the song.
  if (captionCode !== null && !isCaptionCode(captionCode)) {
    console.error(
      `${captionCode} is not a valid caption code, leaving out the captions of ${videoId}`,
    );
    captionCode = null;
  }

  if (!fs.existsSync(TEMP_FOLDER)) {
    fs.mkdirSync(TEMP_FOLDER);
  }

  const filenamePrefix = `yt-${videoId}`;
  const writeBasePath = `${TEMP_FOLDER}/${filenamePrefix}`;

  const videoFilename = `${writeBasePath}.mp4`;
  // Named by language, or two singers' captions for one video would overwrite
  // each other.
  const vttFilename = `${writeBasePath}.${captionCode}.vtt`;
  const ytdlpLogFilename = `${writeBasePath}.log`;

  const tempFilename = `${videoFilename}.tmp`;

  const downloadQueueItem: DownloadQueueItem = {
    downloadType: 1,
    userIdentity,
    songId: videoId,
    suffix: null,
    progress: 0.0,
  };

  if (isVideoCurrentlyDownloading(tempFilename, downloadQueue, 1, videoId)) {
    waitForDownload(downloadQueue, downloadQueueItem, (succeeded) => {
      if (!succeeded) return;

      // The other singer may have asked for no captions, or for different ones.
      // yt-dlp fetches only the captions when it finds the video in place.
      if (captionCode) {
        downloadYoutubeVideo(
          downloadQueue,
          userIdentity,
          videoId,
          captionCode,
          onComplete,
        );
      } else {
        onComplete();
      }
    });

    return;
  } else if (fs.existsSync(tempFilename)) {
    console.error(`${tempFilename} exists but was not in the download queue.`);

    deleteTempFiles(filenamePrefix);
  }

  // yt-dlp asks YouTube about a video before it looks for the file, so a
  // rate limit would fail one that is already here.
  const hadVideo = fs.existsSync(videoFilename);
  if (hadVideo && (!captionCode || fs.existsSync(vttFilename))) {
    console.info(`${videoFilename} already exists, not redownloading`);
    onComplete();
    // Anyone who came in while this video's captions were being fetched.
    finishWaitingDownloads(downloadQueue, downloadQueueItem, true);
    return;
  }

  fs.closeSync(fs.openSync(tempFilename, "w"));

  downloadQueue.push(downloadQueueItem);

  console.info(`Downloading YouTube video to ${videoFilename}`);

  // Appended to, so that the reason for leaving out the captions stays in there.
  const ytdlpLogStream = fs.createWriteStream(ytdlpLogFilename, { flags: "a" });

  const captionArgs = captionCode
    ? [
        "--write-subs",
        "--sub-langs",
        captionCode,
        // Without a name of their own the captions of a webm video, which is
        // converted later, are named after the mp4: "yt-<id>.mp4.en.vtt".
        "-o",
        `subtitle:${writeBasePath}.%(ext)s`,
      ]
    : [];

  const ytdlp = spawn(
    resourcePaths.ytdlp,
    [
      ...YTDLP_BASE_ARGS,
      ...youtubeCookieArgs(),
      ...youtubeJsRuntimeArgs(),
      ...YOUTUBE_NO_LIVE_ARGS,
      ...captionArgs,
      "-S",
      "res:720,ext:mp4:m4a",
      "--recode",
      "mp4",
      "-N",
      "4",
      "--ffmpeg-location",
      resourcePaths.ffmpeg,
      "-o",
      `${videoFilename}`,
      "--",
      videoId,
    ],
    { env: youtubeSpawnEnv(), stdio: ["ignore", "pipe", "pipe"] },
  );

  invariant(ytdlp.stdout);
  invariant(ytdlp.stderr);

  pipeToLog(ytdlp, ytdlpLogStream);

  // The captions come first and reach 100% on their own, so progress counts from
  // the first file that isn't captions.
  let startedVideo = !captionCode;
  ytdlp.stdout.on("data", (data) => {
    const ytdlpLog = data.toString();
    startedVideo ||= /Destination: .*(?<!\.vtt)$/m.test(ytdlpLog);
    if (startedVideo) handleYoutubeDownloadLog(ytdlpLog, downloadQueueItem);
  });

  // yt-dlp fetches the captions first, and doesn't go on to the video when
  // YouTube refuses them. YouTube limits the two separately.
  let ytdlpErrors = "";
  ytdlp.stderr.on("data", (data) => {
    ytdlpErrors += data.toString();
  });

  // If yt-dlp fails to even launch (e.g. missing binary), Node emits "error"
  // instead of "exit". An unhandled "error" event throws, which is an
  // uncaughtException that kills the whole app rather than just this
  // download.
  ytdlp.on("error", (err) => {
    console.error(
      `Error spawning yt-dlp for Youtube Video with ID ${videoId}: ${err.message}`,
    );
    removeVideoDownloadFromQueue(downloadQueue, downloadQueueItem);
    failedDownloads.add(progressKey);
    removeTempFile(tempFilename);
    finishWaitingDownloads(downloadQueue, downloadQueueItem, false);
  });

  ytdlp.on("exit", (code, signal) => {
    removeVideoDownloadFromQueue(downloadQueue, downloadQueueItem);

    // Best-effort: the .tmp marker only guards against a concurrent
    // re-download, and a throw here would be an uncaughtException that
    // kills the whole app.
    try {
      fs.unlinkSync(tempFilename);
    } catch (e) {
      console.error(`Failed cleaning up Youtube download ${videoId}`, e);
    }

    if (code !== 0) {
      // Converting to mp4 writes straight to this name. The next request would
      // take half a file for a finished one.
      if (!hadVideo) removeTempFile(videoFilename);

      console.error(
        `Error downloading Youtube Video with ID ${videoId}: code=${code}, signal=${signal}, log=${ytdlpLogFilename}`,
      );

      if (
        captionCode &&
        (hadVideo || ytdlpErrors.includes("Unable to download video subtitles"))
      ) {
        console.info(`Going on without the captions of ${videoId}`);
        try {
          downloadYoutubeVideo(
            downloadQueue,
            userIdentity,
            videoId,
            null,
            onComplete,
          );
          return;
        } catch (e) {
          console.error(`Failed starting the download of ${videoId} again`, e);
        }
      }

      failedDownloads.add(progressKey);
      finishWaitingDownloads(downloadQueue, downloadQueueItem, false);
      return;
    }

    if (captionCode && !fs.existsSync(vttFilename)) {
      console.error(`${videoId} has no captions with the code ${captionCode}`);
    }

    onComplete();
    finishWaitingDownloads(downloadQueue, downloadQueueItem, true);
  });
}

const NICO_LOOKUP_TIMEOUT_MS = 30 * 1000;

export interface NicoVideoDetails {
  readonly author: string;
  readonly channelId: string;
  readonly description: string;
  readonly lengthSeconds: number;
  readonly title: string;
  readonly thumbnailUrl: string;
  readonly viewCount: number;
}

// yt-dlp is replaced by a current version on every build, so it follows changes
// to Niconico's pages.
export async function fetchNicoVideoInfo(
  videoId: string,
): Promise<NicoVideoDetails> {
  invariant(/^(?:[a-z]{2})?\d+$/.test(videoId), "Not a Niconico video ID");

  const env = { ...process.env };
  delete env.http_proxy;

  const ytdlp = spawn(
    resourcePaths.ytdlp,
    [
      ...YTDLP_BASE_ARGS,
      "--dump-single-json",
      "--ignore-no-formats-error",
      "--",
      `https://www.nicovideo.jp/watch/${videoId}`,
    ],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );
  const timer = setTimeout(() => ytdlp.kill(), NICO_LOOKUP_TIMEOUT_MS);

  try {
    const stdout: Buffer[] = [];
    let stderr = "";
    ytdlp.stdout!.on("data", (chunk) => stdout.push(chunk));
    ytdlp.stderr!.on("data", (chunk) => (stderr += chunk));

    const code = await new Promise((resolve, reject) => {
      ytdlp.on("error", reject);
      ytdlp.on("close", resolve);
    });
    if (code !== 0) {
      throw new Error(`yt-dlp exited with ${code}: ${stderr.trim()}`);
    }

    const info = JSON.parse(Buffer.concat(stdout).toString("utf8"));
    return {
      // Missing once an uploader has deleted their account.
      author: info.uploader ?? "",
      channelId: String(info.uploader_id ?? ""),
      description: info.description ?? "",
      lengthSeconds: Math.round(info.duration ?? 0),
      title: info.title ?? videoId,
      thumbnailUrl: info.thumbnail ?? "",
      viewCount: info.view_count ?? 0,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function downloadNicoVideo(
  downloadQueue: DownloadQueueItem[],
  userIdentity: UserIdentity,
  videoId: string,
  onComplete: () => any,
): void {
  const progressKey = downloadKey(2, videoId, null);
  failedDownloads.delete(progressKey);

  if (!fs.existsSync(TEMP_FOLDER)) {
    fs.mkdirSync(TEMP_FOLDER);
  }

  const filenamePrefix = `nico-${videoId}`;
  const writeBasePath = `${TEMP_FOLDER}/${filenamePrefix}`;

  const videoFilename = `${writeBasePath}.mp4`;
  const ytdlpLogFilename = `${writeBasePath}.log`;

  const tempFilename = `${videoFilename}.tmp`;

  const downloadQueueItem: DownloadQueueItem = {
    downloadType: 2,
    userIdentity,
    songId: videoId,
    suffix: null,
    progress: 0.0,
  };

  if (isVideoCurrentlyDownloading(tempFilename, downloadQueue, 2, videoId)) {
    waitForDownload(downloadQueue, downloadQueueItem, (succeeded) => {
      if (succeeded) onComplete();
    });

    return;
  } else if (fs.existsSync(tempFilename)) {
    console.error(`${tempFilename} exists but was not in the download queue.`);

    deleteTempFiles(filenamePrefix);
  }

  // As for YouTube, yt-dlp would need the site for a video that is already here.
  if (fs.existsSync(videoFilename)) {
    console.info(`${videoFilename} already exists, not redownloading`);
    onComplete();
    return;
  }

  fs.closeSync(fs.openSync(tempFilename, "w"));

  downloadQueue.push(downloadQueueItem);

  console.info(`Downloading Niconico video to ${videoFilename}`);

  const ytdlpLogStream = fs.createWriteStream(ytdlpLogFilename);

  const env = { ...process.env };
  // Don't need a proxy to download from Niconico. Strip it from the *copy*.
  // Deleting from the live process.env instead both left this spawn proxied
  // (env was cloned first) and permanently un-proxied every later spawn, so a
  // single Niconico song would silently break DAM downloads for the session.
  delete env.http_proxy;

  const ytdlp = spawn(
    resourcePaths.ytdlp,
    [
      ...YTDLP_BASE_ARGS,
      "-N",
      "4",
      // Niconico serves video and audio separately. Without ffmpeg yt-dlp
      // leaves them as two files, neither with this name, and still exits 0.
      "--ffmpeg-location",
      resourcePaths.ffmpeg,
      "-o",
      `${videoFilename}`,
      "--",
      `https://www.nicovideo.jp/watch/${videoId}`,
    ],
    {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  invariant(ytdlp.stdout);
  invariant(ytdlp.stderr);

  pipeToLog(ytdlp, ytdlpLogStream);

  ytdlp.stdout.on("data", (data) => {
    handleYoutubeDownloadLog(data.toString(), downloadQueueItem);
  });

  // If yt-dlp fails to even launch (e.g. missing binary), Node emits "error"
  // instead of "exit". An unhandled "error" event throws, which is an
  // uncaughtException that kills the whole app rather than just this
  // download.
  ytdlp.on("error", (err) => {
    console.error(
      `Error spawning yt-dlp for Niconico Video with ID ${videoId}: ${err.message}`,
    );
    removeVideoDownloadFromQueue(downloadQueue, downloadQueueItem);
    failedDownloads.add(progressKey);
    removeTempFile(tempFilename);
    finishWaitingDownloads(downloadQueue, downloadQueueItem, false);
  });

  ytdlp.on("exit", (code, signal) => {
    removeVideoDownloadFromQueue(downloadQueue, downloadQueueItem);

    // Best-effort: the .tmp marker only guards against a concurrent
    // re-download, and a throw here would be an uncaughtException that
    // kills the whole app.
    try {
      fs.unlinkSync(tempFilename);
    } catch (e) {
      console.error(`Failed cleaning up Niconico download ${videoId}`, e);
    }

    if (code === 0) {
      onComplete();
    } else {
      // An unfinished file would pass for the video on the next request.
      removeTempFile(videoFilename);

      failedDownloads.add(progressKey);
      console.error(
        `Error downloading Niconico Video with ID ${videoId}: code=${code}, signal=${signal}, log=${ytdlpLogFilename}`,
      );
    }

    finishWaitingDownloads(downloadQueue, downloadQueueItem, code === 0);
  });
}

// Generates the silent black video the guided warm-up plays against, and
// resolves once it exists.
//
// The warm-up has no track to fetch: its tones are synthesized in the renderer
// by DamGuideMelodySynth. But everything downstream of Player keys off
// <video>.currentTime, and the queue only advances on media events (see the
// queue-advance contract in CLAUDE.md), so the exercise still needs a real
// media element with a real clock and a real "ended". Hence a generated file
// rather than a special case threaded through the player.
//
// Cached per duration in the temp dir like everything else, and served through
// the karafriends:// protocol. Encoding 60s of static black at 10fps takes well
// under a second, and the same exercise length reuses the file thereafter.
const tuningVideosInFlight = new Map<string, Promise<string>>();

export function ensureTuningVideo(durationSecs: number): Promise<string> {
  // Whole tenths, so two exercises of near-identical length share a file rather
  // than each encoding their own.
  const rounded = Math.round(durationSecs * 10) / 10;
  const filename = `tuning-${rounded}.mp4`;
  const outputPath = `${TEMP_FOLDER}/${filename}`;

  if (fs.existsSync(outputPath)) {
    return Promise.resolve(filename);
  }

  // Two people queueing the same warm-up at once share the encode. Two of them
  // would write to the same partial file.
  const inFlight = tuningVideosInFlight.get(filename);
  if (inFlight) return inFlight;

  // Missing on the first run after a reboot, since the OS clears its temp dir.
  fs.mkdirSync(TEMP_FOLDER, { recursive: true });

  const logFilename = `${TEMP_FOLDER}/tuning-${rounded}.log`;
  // Written to a temp name and renamed on success, so a killed encode can't
  // leave a truncated file that every later run treats as a cache hit.
  //
  // The .mp4 stays on the end: ffmpeg picks its muxer from the output
  // extension, and a name ending .mp4.tmp gets "Unable to find a suitable
  // output format".
  const tempPath = `${TEMP_FOLDER}/tuning-${rounded}.partial.mp4`;

  const encode = new Promise<string>((resolve, reject) => {
    makeJoysoundFFmpegCall(
      `tuning-${rounded}`,
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        `color=c=black:s=640x360:r=10:d=${rounded}`,
        // A real (silent) audio track, not none: an audio-less element makes
        // the renderer's Web Audio graph a special case for no benefit, and the
        // gain/pitch-shift chain expects a source.
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=48000:cl=stereo",
        "-t",
        `${rounded}`,
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-preset",
        "ultrafast",
        "-c:a",
        "aac",
        "-shortest",
        tempPath,
      ],
      logFilename,
      null,
      (code, signal) => {
        // This runs from a child process event, where a throw is an uncaught
        // exception and exits the app.
        try {
          if (code === 0 && fs.existsSync(tempPath)) {
            fs.renameSync(tempPath, outputPath);
            resolve(filename);
            return;
          }
          fs.rmSync(tempPath, { force: true });
        } catch (e) {
          reject(e);
          return;
        }
        reject(
          new Error(
            `ffmpeg failed generating the warm-up video: code=${code}, signal=${signal}, log=${logFilename}`,
          ),
        );
      },
      null,
    );
  }).finally(() => tuningVideosInFlight.delete(filename));
  tuningVideosInFlight.set(filename, encode);
  return encode;
}
