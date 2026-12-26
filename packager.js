#!/usr/bin/env yarn node
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const sevenBin = require("7zip-bin");

// Node exits with 0 when a library stops without settling its promise, so the
// run counts as failed until it reaches the end.
process.exitCode = 1;

// The build copies static/ into all four targets. Only the renderer plays the
// music, and only it and the main process read the dictionary.
const isUnusedCopy = (file) =>
  /^build\/prod\/(main_\/bgm|(preload|remocon)\/(bgm|dict))(\/|$)/.test(file);

(async () => {
  const buildFiles = new Set([
    "",
    "/package.json",
    "/build",
    "/build/prod",
    ...fs
      .readdirSync("build/prod", { recursive: true })
      // The packager asks about paths with forward slashes on Windows too.
      .map((file) => `build/prod/${file.replaceAll(path.sep, "/")}`)
      .filter((file) => !isUnusedCopy(file))
      .map((file) => `/${file}`),
  ]);
  // require() fails for this ES module on Node 22.12 with Yarn PnP.
  const { packager } = await import("@electron/packager");
  const output = await packager({
    arch: process.env.PACKAGER_ARCH,
    // The default is an archive, which the app has never been run from.
    asar: false,
    dir: ".",
    extraResource: ["extraResources"],
    ignore: (path) => !buildFiles.has(path),
    out: "dist",
    overwrite: true,
    ...(process.platform === "darwin" && {
      appBundleId: "party.karafriends",
      icon: "appIcons/icon.icns",
      // Only sign + notarize when a notarization key is provided (the release
      // CI sets NOTARIZATION_KEY_PATH). Without it, e.g. a local dev building
      // for their own machine, produce an unsigned .app that still runs
      // locally instead of failing on a missing Developer ID cert.
      ...(process.env.NOTARIZATION_KEY_PATH && {
        osxNotarize: {
          appleApiKey: process.env.NOTARIZATION_KEY_PATH,
          appleApiKeyId: "Z4H7RZ6QUT",
          appleApiIssuer: "69a6de70-1249-47e3-e053-5b8c7c11a4d1",
        },
        osxSign: {
          identity: "Developer ID Application: Emma Worley (WZ6JC3T383)",
          // yt-dlp needs to load python dylibs we don't have control over
          optionsForFile: (path) =>
            path.endsWith("/yt-dlp_macos")
              ? {
                  entitlements: [
                    "com.apple.security.cs.disable-library-validation",
                  ],
                }
              : {},
        },
      }),
    }),
    ...(process.platform === "win32" && {
      icon: "appIcons/icon.ico",
    }),
  });
  // Ship the factory-reset tool at the root of the package, next to the
  // exe, so it's something a user stumbles into rather than something
  // buried in resources/. Windows-only: it resets %APPDATA%/%LOCALAPPDATA%
  // paths that only exist on that platform.
  if (process.platform === "win32") {
    for (const file of fs.readdirSync("userTools")) {
      fs.copyFileSync(
        path.join("userTools", file),
        path.join(String(output), file),
      );
    }
  }

  // The launcher and installer for SteamOS, see docs/steamos.md.
  if (process.platform === "linux") {
    fs.cpSync("linuxTools", String(output), { recursive: true });
    fs.copyFileSync("icon.png", path.join(String(output), "icon.png"));
  }

  console.log(`Built ${output}. Zipping...`);
  // 7za adds to an existing archive, which would keep files from older builds.
  fs.rmSync(`${output}.zip`, { force: true });
  const zip = spawnSync(sevenBin.path7za, [
    "a",
    "-r",
    `${output}.zip`,
    String(output),
  ]);
  if (zip.status !== 0) {
    throw zip.error || new Error(`7za failed: ${zip.stderr}`);
  }
  console.log(`Built ${output}.zip.`);
  process.exitCode = 0;
})();
