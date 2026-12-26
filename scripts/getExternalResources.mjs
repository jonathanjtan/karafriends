#!/usr/bin/node
import fetch from "node-fetch";
import sevenBin from "7zip-bin";
import fs from "fs";
import mv from "mv";
import os from "os";
import path from "path";
import process from "process";
import zlib from "zlib";
import { exec, execFile } from "child_process";
import { pipeline } from "stream/promises";

import { ensurePortraits } from "./getPortraits.mjs";

const pathTo7zip = sevenBin.path7za;
// 7zip-bin's unix binary comes out of the Yarn cache without its executable
// bit, so spawning it fails with EACCES.
if (process.platform !== "win32") {
  try {
    fs.chmodSync(pathTo7zip, 0o755);
  } catch (err) {
    console.error("Could not make 7za executable", err);
  }
}
const buildResourcesDir = `${process.cwd()}/buildResources`;
const extraResourcesDir = `${process.cwd()}/extraResources`;
// ffmpeg takes half a minute to unpack on a slow or busy machine. A failed
// extraction stops the script by itself, so this is only for one that hangs.
const maxMsToWaitForExtraction = 5 * 60 * 1000;

// ffmpeg for macOS must match the *target* arch, which isn't necessarily the
// build host's: an Apple Silicon Mac can also build for x86_64, and then only
// the cargo target in CARGO_ARGS tells. Prefer that signal; fall back to the
// host arch for local dev. We source a native
// arm64 build from eugeneware/ffmpeg-static (GitHub-hosted, versioned, gzipped
// single binary), because evermeet.cx only ships x86_64, which fails with "bad
// CPU type" on Apple Silicon without Rosetta.
function macTargetArch() {
  const cargoArgs = process.env.CARGO_ARGS || "";
  if (cargoArgs.includes("aarch64-apple-darwin")) return "arm64";
  if (cargoArgs.includes("x86_64-apple-darwin")) return "x86_64";
  return process.arch === "arm64" ? "arm64" : "x86_64";
}

const FFMPEG_STATIC_TAG = "b6.1.1";
const macFfmpegUrl = `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFMPEG_STATIC_TAG}/ffmpeg-darwin-${
  macTargetArch() === "arm64" ? "arm64" : "x64"
}.gz`;

// Whether the ffmpeg already here is a macOS binary for the arch being built.
// Both arches unpack to the same path, so one left by a build for the other
// would be packaged without complaint. Reads the Mach-O header's CPU type.
function hasMacFfmpegForTarget(ffmpegPath) {
  if (!fs.existsSync(ffmpegPath)) return false;
  const header = Buffer.alloc(8);
  const fd = fs.openSync(ffmpegPath, "r");
  fs.readSync(fd, header, 0, 8, 0);
  fs.closeSync(fd);
  const cpuType = macTargetArch() === "arm64" ? 0x0100000c : 0x01000007;
  return (
    header.readUInt32LE(0) === 0xfeedfacf && header.readUInt32LE(4) === cpuType
  );
}

// Like macTargetArch, so that arm64 Linux gets an ffmpeg it can run.
function linuxTargetArch() {
  const cargoArgs = process.env.CARGO_ARGS || "";
  if (cargoArgs.includes("aarch64-unknown-linux")) return "arm64";
  if (cargoArgs.includes("x86_64-unknown-linux")) return "x86_64";
  return process.arch === "arm64" ? "arm64" : "x86_64";
}

const linuxFfmpegUrl = `https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-${
  linuxTargetArch() === "arm64" ? "linuxarm64" : "linux64"
}-gpl.tar.xz`;

// Reads the ELF header's machine type, for the same reason as the check above.
function hasLinuxFfmpegForTarget(ffmpegPath) {
  if (!fs.existsSync(ffmpegPath)) return false;
  const header = Buffer.alloc(20);
  const fd = fs.openSync(ffmpegPath, "r");
  fs.readSync(fd, header, 0, 20, 0);
  fs.closeSync(fd);
  const machine = linuxTargetArch() === "arm64" ? 0xb7 : 0x3e;
  return (
    header.readUInt32BE(0) === 0x7f454c46 && header.readUInt16LE(18) === machine
  );
}

// Gunzip a *.gz single-file executable. Renamed into place when complete, so an
// interrupted build doesn't leave half a binary that the next one accepts.
async function gunzipExecutable(srcPath, destPath) {
  await pipeline(
    fs.createReadStream(srcPath),
    zlib.createGunzip(),
    fs.createWriteStream(`${destPath}.tmp`, { mode: 0o755 }),
  );
  fs.renameSync(`${destPath}.tmp`, destPath);
}

// mv copies when the temp dir is on another filesystem, so it goes to a
// temporary name first, or an interrupted copy passes for the whole file.
function moveIntoPlace(srcPath, destPath, done) {
  mv(srcPath, `${destPath}.tmp`, (err) => {
    if (err) {
      console.error(err);
      throw err;
    }
    fs.renameSync(`${destPath}.tmp`, destPath);
    done();
  });
}

// Retries thrown network errors as well as bad statuses: some of these hosts
// reset the connection rather than answering when they rate-limit an IP.
async function fetchWithRetries(url, retries) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)));
    }
    try {
      const res = await fetch(url);
      if (res.ok) return res;
      lastError = new Error(`${url} answered ${res.status}`);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

async function downloadFile(url, path) {
  const res = await fetchWithRetries(url, 3);
  // Renamed into place when complete, so a transfer that breaks off doesn't
  // take a working copy with it.
  try {
    await pipeline(res.body, fs.createWriteStream(`${path}.tmp`));
    fs.renameSync(`${path}.tmp`, path);
  } catch (err) {
    // Everything in extraResources gets packaged, leftovers included.
    fs.rmSync(`${path}.tmp`, { force: true });
    throw err;
  }
}

const winTasks = {
  ytdlpUrl:
    "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe",
  ytdlpPath: `${extraResourcesDir}/ytdlp/yt-dlp.exe`,
  doChecks: () => [
    fs.existsSync(`${extraResourcesDir}/ytdlp/yt-dlp.exe`),
    fs.existsSync(`${extraResourcesDir}/ffmpeg/win/ffmpeg.exe`),
    fs.existsSync(`${buildResourcesDir}/asio/asiosdk/common/asio.h`),
  ],
  prepareDirs: async (tmpDir) =>
    Promise.all([
      fs.mkdir(`${tmpDir}/ffmpeg/win`, { recursive: true }, () => null),
      fs.mkdir(`${extraResourcesDir}/ytdlp`, { recursive: true }, () => null),
      fs.mkdir(
        `${extraResourcesDir}/ffmpeg/win`,
        { recursive: true },
        () => null,
      ),
      fs.mkdir(`${tmpDir}/asio`, { recursive: true }, () => null),
      fs.mkdir(`${buildResourcesDir}/asio`, { recursive: true }, () => null),
    ]),
  getAssets: async (tmpDir) =>
    Promise.all([
      downloadFile(
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe",
        `${extraResourcesDir}/ytdlp/yt-dlp.exe`,
      ),
      downloadFile(
        "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-full.7z",
        `${tmpDir}/ffmpeg/win/ffmpeg.7z`,
      ),
      downloadFile(
        "https://www.steinberg.net/asiosdk",
        `${tmpDir}/asio/asio.zip`,
      ),
    ]),
  extractAssets: async (tmpDir, hasFinishedExtracting) => {
    execFile(
      pathTo7zip,
      [
        "e",
        `${tmpDir}/ffmpeg/win/ffmpeg.7z`,
        "-y",
        `-o${tmpDir}/ffmpeg/win/contents`,
      ],
      (error, stdout, stderr) => {
        moveIntoPlace(
          `${tmpDir}/ffmpeg/win/contents/ffmpeg.exe`,
          `${extraResourcesDir}/ffmpeg/win/ffmpeg.exe`,
          () => (hasFinishedExtracting[0] = true),
        );
      },
    );
    execFile(
      pathTo7zip,
      ["x", `${tmpDir}/asio/asio.zip`, "-y", `-o${buildResourcesDir}/asio`],
      (error, stdout, stderr) => {
        if (error) {
          console.error(error);
          throw error;
        }
        hasFinishedExtracting[1] = true;
      },
    );
  },
  setPermissions: () => null,
};

const macosTasks = {
  ytdlpUrl:
    "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos",
  ytdlpPath: `${extraResourcesDir}/ytdlp/yt-dlp_macos`,
  doChecks: () => [
    fs.existsSync(`${extraResourcesDir}/ytdlp/yt-dlp_macos`),
    hasMacFfmpegForTarget(`${extraResourcesDir}/ffmpeg/macos/ffmpeg`),
    fs.existsSync(buildResourcesDir),
  ],
  prepareDirs: async (tmpDir) =>
    Promise.all([
      fs.mkdir(`${tmpDir}/ffmpeg/macos`, { recursive: true }, () => null),
      fs.mkdir(`${extraResourcesDir}/ytdlp`, { recursive: true }, () => null),
      fs.mkdir(
        `${extraResourcesDir}/ffmpeg/macos`,
        { recursive: true },
        () => null,
      ),
      fs.mkdir(buildResourcesDir, () => null),
    ]),
  getAssets: async (tmpDir) =>
    Promise.all([
      downloadFile(
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos",
        `${extraResourcesDir}/ytdlp/yt-dlp_macos`,
      ),
      downloadFile(macFfmpegUrl, `${tmpDir}/ffmpeg/macos/ffmpeg.gz`),
    ]),
  extractAssets: async (tmpDir, hasFinishedExtracting) => {
    await gunzipExecutable(
      `${tmpDir}/ffmpeg/macos/ffmpeg.gz`,
      `${extraResourcesDir}/ffmpeg/macos/ffmpeg`,
    );
    hasFinishedExtracting[0] = true;
    hasFinishedExtracting[1] = true;
  },
  setPermissions: () => {
    fs.chmodSync(`${extraResourcesDir}/ffmpeg/macos/ffmpeg`, "755");
    fs.chmodSync(`${extraResourcesDir}/ytdlp/yt-dlp_macos`, "755");
  },
};

// The build that brings its own Python. The plain "yt-dlp" file needs a recent
// python3 on the computer, and Steam can start an app in a container without one.
const linuxYtdlpUrl = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux${
  linuxTargetArch() === "arm64" ? "_aarch64" : ""
}`;

const linuxTasks = {
  ytdlpUrl: linuxYtdlpUrl,
  ytdlpPath: `${extraResourcesDir}/ytdlp/yt-dlp`,
  doChecks: () => [
    fs.existsSync(`${extraResourcesDir}/ytdlp/yt-dlp`),
    hasLinuxFfmpegForTarget(`${extraResourcesDir}/ffmpeg/linux/ffmpeg`),
    fs.existsSync(buildResourcesDir),
  ],
  prepareDirs: async (tmpDir) =>
    Promise.all([
      fs.mkdir(`${tmpDir}/ffmpeg/linux`, { recursive: true }, () => null),
      fs.mkdir(`${extraResourcesDir}/ytdlp`, { recursive: true }, () => null),
      fs.mkdir(
        `${extraResourcesDir}/ffmpeg/linux`,
        { recursive: true },
        () => null,
      ),
      fs.mkdir(buildResourcesDir, () => null),
    ]),
  getAssets: async (tmpDir) =>
    Promise.all([
      downloadFile(linuxYtdlpUrl, `${extraResourcesDir}/ytdlp/yt-dlp`),
      // GitHub-hosted; johnvansickle.com resets connections from some IPs.
      downloadFile(linuxFfmpegUrl, `${tmpDir}/ffmpeg/linux/ffmpeg.tar.xz`),
    ]),
  extractAssets: async (tmpDir, hasFinishedExtracting) => {
    execFile(
      pathTo7zip,
      [
        "e",
        `${tmpDir}/ffmpeg/linux/ffmpeg.tar.xz`,
        "-y",
        `-o${tmpDir}/ffmpeg/linux/xz`,
      ],
      (error, stdout, stderr) => {
        execFile(
          pathTo7zip,
          [
            "e",
            `${tmpDir}/ffmpeg/linux/xz/ffmpeg.tar`,
            "-y",
            `-o${tmpDir}/ffmpeg/linux/contents`,
          ],
          (error, stdout, stderr) => {
            moveIntoPlace(
              `${tmpDir}/ffmpeg/linux/contents/ffmpeg`,
              `${extraResourcesDir}/ffmpeg/linux/ffmpeg`,
              () => (hasFinishedExtracting[0] = true),
            );
          },
        );
      },
    );
    hasFinishedExtracting[1] = true;
  },
  setPermissions: () => {
    fs.chmodSync(`${extraResourcesDir}/ffmpeg/linux/ffmpeg`, "755");
    fs.chmodSync(`${extraResourcesDir}/ytdlp/yt-dlp`, "755");
  },
};

// yt-dlp goes stale fast: YouTube regularly changes its player in ways that
// break older releases (bot-check walls, signature/n-param solving), so
// unlike the stable ffmpeg/asio assets it must be refreshed to the latest
// release on every build rather than cached by the existence check below.
// (A bundled 2026.03.17 binary silently failed every YouTube MV download
// with "Sign in to confirm you're not a bot" until this was added.)
async function refreshYtdlp(tasks) {
  await fs.promises.mkdir(path.dirname(tasks.ytdlpPath), { recursive: true });
  try {
    await downloadFile(tasks.ytdlpUrl, tasks.ytdlpPath);
  } catch (err) {
    // Offline, build with the copy already here.
    if (!fs.existsSync(tasks.ytdlpPath)) throw err;
    console.warn(
      "Could not refresh yt-dlp, building with the copy already here. If it is old, YouTube downloads may fail.",
      err,
    );
  }
  if (process.platform !== "win32") {
    fs.chmodSync(tasks.ytdlpPath, "755");
  }
}

// Current ASIO SDKs include their own headers by path from the SDK's root
// ("host/pc/asiolist.h"), and asio-sys, up to 0.4.0 at least, only puts the
// folders inside it on the include path, so an ASIO build stops at the first
// one. Every header is in one of those folders, so the bare name finds it.
function flattenAsioIncludes() {
  const sdkDir = `${buildResourcesDir}/asio/asiosdk`;
  for (const dir of ["common", "host", "host/pc"]) {
    if (!fs.existsSync(`${sdkDir}/${dir}`)) continue;
    for (const name of fs.readdirSync(`${sdkDir}/${dir}`)) {
      if (!/\.(h|cpp)$/i.test(name)) continue;
      const file = `${sdkDir}/${dir}/${name}`;
      // Not every file in the SDK is UTF-8, and latin1 keeps the bytes as is.
      const source = fs.readFileSync(file, "latin1");
      const flattened = source.replace(
        /(#\s*include\s*")(?:common|host|host\/pc)\/([^"/]+")/g,
        "$1$2",
      );
      if (flattened !== source) fs.writeFileSync(file, flattened, "latin1");
    }
  }
}

async function getExternalResources(tasks) {
  await ensurePortraits();
  await refreshYtdlp(tasks);
  if (tasks.doChecks().every((check) => check === true)) {
    flattenAsioIncludes();
    return;
  }
  const tmpDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "karafriends_getExternalResources"),
  );
  await tasks.prepareDirs(tmpDir);
  await tasks.getAssets(tmpDir);

  let hasFinishedExtracting = [false, false];
  let msToWaitForExtraction = maxMsToWaitForExtraction;
  await tasks.extractAssets(tmpDir, hasFinishedExtracting);
  await new Promise(async () => {
    while (
      msToWaitForExtraction > 0 &&
      !hasFinishedExtracting.every((x) => x)
    ) {
      await new Promise((r) => setTimeout(r, 200));
      msToWaitForExtraction -= 200;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (!hasFinishedExtracting.every((x) => x)) {
      console.error(
        `Extracting resources did not complete after ${maxMsToWaitForExtraction} ms and was aborted!`,
      );
      process.exit(1);
    }
    if (!tasks.doChecks().every((check) => check === true)) {
      console.error("An external resource wasn't successfully downloaded!");
      process.exit(1);
    }
    tasks.setPermissions();
    flattenAsioIncludes();
    process.exit(0);
  });
}

const tasks =
  process.platform === "win32"
    ? winTasks
    : process.platform === "darwin"
      ? macosTasks
      : linuxTasks;

await getExternalResources(tasks);
