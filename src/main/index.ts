import "./winFileUrlFix";

import { fileURLToPath } from "url";

// tslint:disable-next-line:no-submodule-imports no-implicit-dependencies
import { default as nativeAudioUrl } from "url:../../native/index.node";
const nativeAudio = require(fileURLToPath(nativeAudioUrl)); // tslint:disable-line:no-var-requires

// No crash reporting is wired up here: a hardcoded Sentry DSN sent every
// event to a project this fork cannot read, while still paying for
// `debug: true` console chatter and @sentry/node's require-in-the-middle
// patching (a contributor to the "first GraphQL request after launch
// throws" flake). If reporting is added back, it needs its own DSN read
// from config rather than hardcoded.
function handleError(err: unknown) {
  console.error("Fatal error:", err);
  // `console.error` to a pipe, which is what `run-dev` has via concurrently,
  // is async, so exiting in the same tick can truncate the message that is
  // now the only record of a fatal error. Give it a tick to drain.
  setTimeout(() => process.exit(1), 100);
}

process.on("uncaughtException", handleError);
process.on("unhandledRejection", handleError);

// When whatever reads the app's output has gone away (a closed pipe), every
// write to it is an "error" event. With nothing listening for that, the next log
// line would exit the app.
process.stdout.on("error", () => undefined);
process.stderr.on("error", () => undefined);

// `_run-dev` runs under `concurrently --kill-others`, which SIGTERMs this
// process the instant the dev server is stopped. Node's default SIGTERM/
// SIGINT handling exits immediately without draining pending debounce
// timers, so any reading/ranking cache entries resolved in the last
// debounce window (or a whole in-flight primeRankings sweep) never reached
// disk, and got re-searched against DAM/JOYSOUND on the very next launch.
// Flush synchronously before exiting so restarts actually see prior work.
function flushCachesAndExit() {
  flushReadingCacheOnShutdown();
  flushRankingCacheOnShutdown();
  process.exit(0);
}
process.on("SIGINT", flushCachesAndExit);
process.on("SIGTERM", flushCachesAndExit);

import inspector from "inspector";

// Start a debug server if one isn't already open; inspector.open() throws if one is.
if (inspector.url() === undefined) inspector.open();

import fs from "fs";
import path from "path";

import compression from "compression";
import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  IpcMainEvent,
  powerSaveBlocker,
  protocol,
  screen,
} from "electron"; // tslint:disable-line:no-implicit-dependencies
import isDev from "electron-is-dev";
import express from "express";

import karafriendsConfig, { configProblem } from "../common/config";
import { TEMP_FOLDER } from "./../common/videoDownloader";
import { MinseiAPI } from "./damApi";
import {
  applyGraphQLMiddleware,
  flushReadingCacheOnShutdown,
  setSettingsPoppedOut,
} from "./graphql";
import { JoysoundAPI } from "./joysoundApi";
import setupMdns from "./mdns";
import remoconReverseProxy from "./middleware/remoconReverseProxy";
import remoconServiceWorkerAllowed from "./middleware/remoconServiceWorkerAllowed";
import { applyPortraitsMiddleware } from "./portraits";
import { flushRankingCacheOnShutdown } from "./rankings";
import { tempFilePath } from "./tempFilePath";

// tslint:disable-next-line:no-submodule-imports no-implicit-dependencies
import { default as preloadUrl } from "url:../preload";

try {
  nativeAudio.allocConsole();
} catch (e) {
  console.error(e);
}

setupMdns();

protocol.registerSchemesAsPrivileged([
  {
    scheme: "karafriends",
    privileges: {
      // standard + corsEnabled make this scheme requestable cross-origin from
      // the file:// renderer; without them Chromium blocks e.g. a <video src>
      // pointing at karafriends:// with a CORS error. secure keeps it a
      // trustworthy origin. NB: a standard scheme lowercases the URL host, so
      // the (case-sensitive) file name must live in the path -- see the handler
      // and the karafriends://local/<file> URLs in the renderer.
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

let rendererWindow: BrowserWindow | null;
// The sidebar, detached into its own window (renderer bundle loaded with
// ?panel=settings). Null whenever it isn't open.
let settingsPanelWindow: BrowserWindow | null = null;
// The join QR, likewise (?panel=qr), for parking on a second display.
let qrPanelWindow: BrowserWindow | null = null;

const rendererWebPreferences = {
  allowRunningInsecureContent: false,
  // An occluded/hidden window freezes requestAnimationFrame, which
  // strands BGM volume fades mid-flight (audio keeps playing at volume 0
  // and the fade-aware watchdog waits on the frozen fade forever).
  backgroundThrottling: false,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  nodeIntegrationInWorker: false,
  preload: fileURLToPath(preloadUrl),
  sandbox: false,
  webSecurity: true,
};

function rendererUrl(query: string = ""): string {
  return isDev
    ? `http://localhost:${karafriendsConfig.devPort}/renderer/${query}`
    : `file://${path.join(__dirname, "..", "..", "build", "prod", "renderer", "index.html")}${query}`;
}

// Relay a bus message to every renderer window except the one that sent it.
// The big screen and the popped-out panel are separate processes; this is the
// only channel they share (see preload's `settingsPanel`).
function broadcastSettingsPanelMessage(
  sender: Electron.WebContents | null,
  message: unknown,
) {
  [rendererWindow, settingsPanelWindow].forEach((win) => {
    if (win && !win.isDestroyed() && win.webContents !== sender) {
      win.webContents.send("settings-panel-message", message);
    }
  });
}

function createSettingsPanelWindow() {
  if (settingsPanelWindow && !settingsPanelWindow.isDestroyed()) {
    settingsPanelWindow.show();
    settingsPanelWindow.focus();
    return;
  }

  settingsPanelWindow = new BrowserWindow({
    // Always framed, even in the fullscreen production build: this window
    // exists to be moved to a second display and closed again.
    frame: true,
    title: "karafriends Settings",
    width: 420,
    height: 900,
    minWidth: 260,
    minHeight: 320,
    webPreferences: rendererWebPreferences,
  });

  // Rejects if the load fails or the window is closed first, and an unhandled
  // rejection exits the app.
  settingsPanelWindow
    .loadURL(rendererUrl("?panel=settings"))
    .catch((err) => console.error("Failed to load the settings panel:", err));
  // Hand the whole big screen to the video.
  setSettingsPoppedOut(true);

  settingsPanelWindow.on("closed", () => {
    settingsPanelWindow = null;
    setSettingsPoppedOut(false);
    // The big screen stops publishing mic levels nobody is watching.
    broadcastSettingsPanelMessage(null, { type: "panelClosed" });
  });
}

function createQrPanelWindow() {
  if (qrPanelWindow && !qrPanelWindow.isDestroyed()) {
    qrPanelWindow.show();
    qrPanelWindow.focus();
    return;
  }

  qrPanelWindow = new BrowserWindow({
    // Framed even in the fullscreen production build: the point of this
    // window is to be dragged to a second display and left there.
    frame: true,
    title: "karafriends Join",
    width: 480,
    height: 620,
    minWidth: 240,
    minHeight: 300,
    backgroundColor: "#ffffff",
    webPreferences: rendererWebPreferences,
  });

  // Rejects if the load fails or the window is closed first, and an unhandled
  // rejection exits the app.
  qrPanelWindow
    .loadURL(rendererUrl("?panel=qr"))
    .catch((err) => console.error("Failed to load the QR panel:", err));

  qrPanelWindow.on("closed", () => {
    qrPanelWindow = null;
  });
}

function createWindow() {
  rendererWindow = new BrowserWindow({
    // On Linux it is up to the window manager to make a window fullscreen, and
    // one that doesn't would leave it at 800x600.
    ...(process.platform === "linux" &&
      !isDev &&
      screen.getPrimaryDisplay().bounds),
    frame: isDev,
    fullscreen: !isDev,
    webPreferences: rendererWebPreferences,
  });

  // A renderer crash (GPU reset, OOM, native fault) would otherwise leave the
  // karaoke display permanently blank. Reload the window so the show goes on.
  rendererWindow.webContents.on("render-process-gone", (_event, details) => {
    console.error(`Renderer process gone (${details.reason})`);
    if (details.reason !== "clean-exit") {
      rendererWindow?.reload();
    }
  });

  // Nothing works without the big screen, but a pop-out window left open on
  // another display would keep the app (and its port) alive with nothing to
  // show for it, so the next launch couldn't start.
  rendererWindow.on("closed", () => {
    rendererWindow = null;
    app.quit();
  });

  // Ignore CORS when fetching ipcasting HLS and when sending requests to remocon
  const session = rendererWindow.webContents.session;
  const ignoreCORSFilter = {
    urls: [
      "https://*.ipcasting.jp/*",
      `http://localhost:${karafriendsConfig.remoconPort}/*`, // TODO: Set CORS headers on the Express side and remove this
    ],
  };

  session.webRequest.onBeforeSendHeaders(
    ignoreCORSFilter,
    (details, callback) => {
      delete details.requestHeaders.Origin;
      callback({ requestHeaders: details.requestHeaders });
    },
  );

  session.webRequest.onHeadersReceived(
    ignoreCORSFilter,
    (details, callback) => {
      // ACAO cannot be set twice; the Express static middleware already
      // sets it.
      if (details.responseHeaders) {
        delete details.responseHeaders["access-control-allow-origin"];
        details.responseHeaders["Access-Control-Allow-Origin"] = ["*"];
      }
      callback({ responseHeaders: details.responseHeaders });
    },
  );

  if (karafriendsConfig.proxyEnable) {
    session
      .setProxy({
        proxyRules: `${karafriendsConfig.proxyHost}:${karafriendsConfig.proxyPort}`,
        proxyBypassRules: "<local>,192.168.0.0/16,172.16.0.0/12,10.0.0.0/8",
      })
      .catch((err) => console.error("Failed to set proxy:", err));

    // session.setProxy only covers Chromium's network stack. ffmpeg is
    // *spawned*, so the one thing it can inherit is http_proxy, and
    // downloadDamVideo deliberately passes no `env:` of its own, so setting it
    // here is what routes DAM's CDN through the proxy. youtubeSpawnEnv() and
    // the Niconico path strip it back out, keeping YouTube on the real IP
    // where it is far less likely to be bot-walled than a datacenter exit.
    const { proxyHost, proxyPort, proxyUser, proxyPass } = karafriendsConfig;
    const auth = proxyUser
      ? `${encodeURIComponent(proxyUser)}:${encodeURIComponent(proxyPass)}@`
      : "";
    process.env.http_proxy = `http://${auth}${proxyHost}:${proxyPort}`;
  }

  protocol.registerFileProtocol("karafriends", (request, callback) => {
    console.log(`Got protocol request: ${request.method} ${request.url}`);
    // URLs are karafriends://local/<file>; the case-sensitive file name is in
    // the path (the standard-scheme host is lowercased, so it can't go there).
    const file = tempFilePath(TEMP_FOLDER, new URL(request.url).pathname);
    // -6 is net::ERR_FILE_NOT_FOUND.
    callback(file === null ? { error: -6 } : { path: file });
  });

  const expressApp = express();

  expressApp.use(compression());

  applyGraphQLMiddleware(expressApp);

  applyPortraitsMiddleware(expressApp);

  expressApp.use(remoconServiceWorkerAllowed());

  // This middleware terminates the request/response cycle and should be applied last
  expressApp.use(remoconReverseProxy(karafriendsConfig.devPort));

  // A failed load (dev server not ready, a transient file/protocol error) would
  // leave the display blank, and the unhandled loadURL rejection would reach
  // the process-level handler and exit. Catch it and retry a few times.
  let rendererLoadAttempts = 0;
  const loadRenderer = () => {
    rendererWindow
      ?.loadURL(rendererUrl())
      .catch((err) => console.error("Failed to load the renderer:", err));
  };
  rendererWindow.webContents.on(
    "did-fail-load",
    (_event, errorCode, errorDescription, _url, isMainFrame) => {
      // -3 (ERR_ABORTED) is a benign navigation cancel, not a real failure.
      if (!isMainFrame || errorCode === -3) return;
      console.error(
        `Renderer failed to load (${errorCode} ${errorDescription})`,
      );
      if (rendererLoadAttempts++ < 10) setTimeout(loadRenderer, 1000);
    },
  );
  loadRenderer();

  // A reloaded big screen has no idea the panel window is still open (it would
  // show its own docked copy of the settings and stop feeding the panel mic
  // levels). Main is the authority on which windows exist, so it re-announces.
  rendererWindow.webContents.on("did-finish-load", () => {
    if (settingsPanelWindow && !settingsPanelWindow.isDestroyed()) {
      broadcastSettingsPanelMessage(settingsPanelWindow.webContents, {
        type: "panelOpened",
      });
    }
  });

  ipcMain.on("open-settings-panel", () => createSettingsPanelWindow());

  ipcMain.on("close-settings-panel", () => {
    if (settingsPanelWindow && !settingsPanelWindow.isDestroyed()) {
      settingsPanelWindow.close();
    }
  });

  ipcMain.on("open-qr-panel", () => createQrPanelWindow());

  ipcMain.on("close-qr-panel", () => {
    if (qrPanelWindow && !qrPanelWindow.isDestroyed()) {
      qrPanelWindow.close();
    }
  });

  ipcMain.on("settings-panel-message", (event: IpcMainEvent, message) =>
    broadcastSettingsPanelMessage(event.sender, message),
  );

  ipcMain.on("config", (event: IpcMainEvent) => {
    console.log("Sending config over ipc");
    // The pages have no use for account or proxy credentials.
    event.returnValue = {
      ...karafriendsConfig,
      damUsername: "",
      damPassword: "",
      joysoundEmail: "",
      joysoundPassword: "",
      proxyUser: "",
      proxyPass: "",
    };
  });

  // Save a PNG of the renderer window (the score card overlaid on the video)
  // to the app's data dir (score-cards/, beside config.yaml). The renderer
  // asks once per revealed card; keep this best-effort and never throw across
  // the IPC boundary, so a failed grab (window gone, disk full) can't take down
  // a scoring path.
  ipcMain.handle(
    "save-score-card",
    async (
      _event,
      meta: { songName: string; band: string; overall: number },
    ): Promise<string | null> => {
      if (!rendererWindow) return null;
      try {
        const image = await rendererWindow.webContents.capturePage();
        const dir = path.join(app.getPath("userData"), "score-cards");
        fs.mkdirSync(dir, { recursive: true });

        // Sortable timestamp + a filesystem-safe slug of the song, so a night
        // of songs lands in chronological order and stays recognizable.
        const stamp = new Date()
          .toISOString()
          .slice(0, 19)
          .replace(/:/g, "")
          .replace("T", "_");
        const slug =
          meta.songName.replace(/[^\p{L}\p{N}]+/gu, "_").slice(0, 40) || "song";
        const file = path.join(
          dir,
          `${stamp}_${slug}_${meta.band}_${meta.overall}.png`,
        );

        fs.writeFileSync(file, image.toPNG());
        console.log(`Saved score card to ${file}`);
        return file;
      } catch (err) {
        console.error("Failed to save score card screenshot:", err);
        return null;
      }
    },
  );

  // Append a batch of latency-probe sample lines to a per-day log under the
  // app's own data dir (next to config.yaml), so scoring calibration data can
  // be collected from the packaged app just by turning pitchProbeEnabled on,
  // with no terminal or stdout capture needed (a Finder-launched .app has
  // nowhere to tee). userData rather than a temp dir so a night's captures
  // survive an OS temp sweep. The renderer only sends batches while the flag is
  // on. Best-effort: a failed write is logged and dropped, never thrown across
  // the boundary.
  ipcMain.on("append-probe-log", (_event, lines: string[]) => {
    if (!Array.isArray(lines) || lines.length === 0) return;
    try {
      const dir = path.join(app.getPath("userData"), "probe-logs");
      fs.mkdirSync(dir, { recursive: true });
      const day = new Date().toISOString().slice(0, 10);
      fs.appendFileSync(
        path.join(dir, `probe-${day}.log`),
        lines.join("\n") + "\n",
      );
    } catch (err) {
      console.error("Failed to append probe log:", err);
    }
  });
}

app.on("ready", () => {
  createWindow();
  if (process.platform === "linux") {
    // A handheld goes to sleep when nobody touches it, and a room that queues
    // songs from phones never does. A playing video keeps the screen on by
    // itself, but nothing does between songs.
    powerSaveBlocker.start("prevent-display-sleep");
  }
  if (configProblem && rendererWindow) {
    dialog
      .showMessageBox(rendererWindow, {
        type: "warning",
        message: configProblem,
      })
      .catch((err) => console.error("Failed to show the config warning:", err));
  }
});

app.on("window-all-closed", () => {
  app.quit();
});

// Covers app.quit()/Cmd+Q in addition to the SIGINT/SIGTERM handlers above,
// which only fire for a terminal-driven stop (e.g. `_run-dev`'s
// concurrently --kill-others).
app.on("before-quit", () => {
  flushReadingCacheOnShutdown();
  flushRankingCacheOnShutdown();
});

// Windows with the question below open, so that a second keypress doesn't ask
// again.
const askingToReload = new WeakSet<BrowserWindow>();

function refreshRendererWindow() {
  // Reload whichever window has focus: the settings panel is a second
  // renderer window, and reloading the big screen out from under someone who
  // hit Cmd+R in the panel would interrupt the playing song.
  const target = BrowserWindow.getFocusedWindow() ?? rendererWindow;
  if (!target || askingToReload.has(target)) return;
  askingToReload.add(target);
  // Not showMessageBoxSync: that stops the whole main process, and with it
  // every phone and the playing video, until somebody answers.
  dialog
    .showMessageBox(target, {
      message: "Are you sure you want to reload this window?",
      buttons: ["Reload", "Cancel"],
    })
    .then(({ response }) => {
      askingToReload.delete(target);
      if (response === 0 && !target.isDestroyed()) target.reload();
    })
    .catch((err) => {
      askingToReload.delete(target);
      console.error("Failed to ask about the reload:", err);
    });
}

if (process.platform === "linux") {
  // Under Wayland a global shortcut either never arrives, or stays taken for
  // the whole computer once a window has had the focus. So read the keys from
  // the windows.
  app.on("browser-window-created", (_event, window) => {
    window.webContents.on("before-input-event", (event, input) => {
      const { alt, control, key, meta, shift, type } = input;
      if (type !== "keyDown" || alt || meta || shift) return;
      if (control ? key.toLowerCase() !== "r" : key !== "F5") return;
      // Or the default menu reloads the window without asking.
      event.preventDefault();
      refreshRendererWindow();
    });
  });
} else {
  app.on("browser-window-focus", () => {
    globalShortcut.register("CommandOrControl+R", refreshRendererWindow);
    globalShortcut.register("F5", refreshRendererWindow);
  });

  app.on("browser-window-blur", () => {
    globalShortcut.unregister("CommandOrControl+R");
    globalShortcut.unregister("F5");
  });
}

app.on("login", (event, _webContents, _request, authInfo, callback) => {
  const { host, isProxy, port } = authInfo;
  // Any website can ask for a password as well, and must not get the proxy's.
  // Unanswered, the request fails like any other that is refused.
  if (!isProxy || !karafriendsConfig.proxyEnable) {
    console.warn(`Ignored a request to log in from ${host}:${port}`);
    return;
  }
  event.preventDefault();
  callback(karafriendsConfig.proxyUser, karafriendsConfig.proxyPass);
});
