// Runs both WDIO suites against an already built build/dev (yarn build-dev).
// Needs no DAM or JOYSOUND account and no proxy.
import { spawn, spawnSync } from "child_process";
import fs from "fs";
import net from "net";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const self = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(self), "..", "..");

// Electron and the app's own window need an X server.
if (
  process.platform === "linux" &&
  !process.env.DISPLAY &&
  !process.env.WAYLAND_DISPLAY
) {
  const { status, error } = spawnSync(
    "xvfb-run",
    ["-a", process.execPath, self],
    { stdio: "inherit" },
  );
  if (error) console.error("No display, and xvfb-run failed:", error.message);
  process.exit(status ?? 1);
}

for (const file of [
  "main_/index.js",
  "renderer/index.html",
  "remocon/index.html",
]) {
  if (!fs.existsSync(path.join(repoRoot, "build", "dev", file))) {
    console.error(
      `build/dev/${file} is missing. Run \`yarn build-dev\` first.`,
    );
    process.exit(1);
  }
}

// A throwaway config and temp dir, so a run neither reads nor changes the
// accounts, queue or history of a real install on this machine.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "kfwdio-"));
const userData = path.join(scratch, "userData");
const tmp = path.join(scratch, "tmp");
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(tmp);
// electron.js starts with "#!/usr/bin/env yarn node", which Linux can't run.
// chromedriver does not keep NODE_OPTIONS, so PnP is loaded explicitly.
const electronLauncher = path.join(scratch, "electron");
fs.writeFileSync(
  electronLauncher,
  `#!/bin/sh\nexec "${process.execPath}" --require "${repoRoot}/.pnp.cjs" "${repoRoot}/electron.js" "$@"\n`,
  { mode: 0o755 },
);
// A proxy on a closed port: DAM and JOYSOUND requests fail at once instead of
// sending the placeholder credentials to the real services.
fs.writeFileSync(
  path.join(userData, "config.yaml"),
  "proxyEnable: true\nproxyHost: 127.0.0.1\nproxyPort: 9\n",
);

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const devPort = await freePort();
const env = {
  ...process.env,
  KARAFRIENDS_DEV_PORT: String(devPort),
  KARAFRIENDS_WDIO_ELECTRON: electronLauncher,
  KARAFRIENDS_WDIO_USER_DATA: userData,
  // WDIO downloads browsers and drivers here; keep them between runs.
  KARAFRIENDS_WDIO_CACHE: os.tmpdir(),
  // The app looks for ffmpeg in the repository only in development mode.
  NODE_ENV: "development",
  TMPDIR: tmp,
  // macOS takes the temp dir from this instead.
  MAC_CHROMIUM_TMPDIR: tmp,
};

// Each child leads its own process group, because electron.js does not pass a
// signal on to the Electron process it starts.
const children = new Set();
function start(command, args, childEnv) {
  const child = spawn(command, args, {
    cwd: repoRoot,
    env: childEnv,
    stdio: "inherit",
    detached: process.platform !== "win32",
    shell: process.platform === "win32",
  });
  children.add(child);
  child.done = new Promise((resolve) => {
    child.on("error", (err) => {
      console.error(err);
      resolve(1);
    });
    child.on("exit", (code) => resolve(code ?? 1));
  });
  return child;
}

function signalGroup(child, signal) {
  try {
    if (process.platform === "win32") child.kill(signal);
    else process.kill(-child.pid, signal);
    return true;
  } catch {
    return false;
  }
}

// Waits for the whole group, which may still be writing to the scratch dir.
async function stop(child) {
  children.delete(child);
  signalGroup(child, "SIGTERM");
  const deadline = Date.now() + 10 * 1000;
  while (process.platform !== "win32" && signalGroup(child, 0)) {
    if (Date.now() > deadline) signalGroup(child, "SIGKILL");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function waitFor(url, child) {
  let exited = false;
  child.done.then(() => (exited = true));
  const deadline = Date.now() + 120 * 1000;
  while (!exited && Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(
    `${url} ${exited ? "server exited before serving" : "timed out"}`,
  );
}

// wdio has exited with 0 without running a test, so a suite passes only when
// its config's onComplete hook has written down that tests ran.
async function passes(suite, remoconPort) {
  const resultFile = path.join(scratch, `${suite}.json`);
  const code = await start(
    "yarn",
    ["pnpify", "wdio", "run", `${suite}.wdio.conf.ts`],
    {
      ...env,
      KARAFRIENDS_REMOCON_PORT: String(remoconPort),
      KARAFRIENDS_WDIO_RESULT: resultFile,
    },
  ).done;
  if (!fs.existsSync(resultFile)) {
    console.error(`The ${suite} suite stopped before running its tests.`);
    return false;
  }
  const { finished, passed } = JSON.parse(fs.readFileSync(resultFile, "utf8"));
  console.log(`${suite}: ${passed} of ${finished} test files passed`);
  return code === 0 && finished > 0 && passed === finished;
}

async function cleanUp() {
  await Promise.all([...children].map(stop));
  try {
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10 });
  } catch (err) {
    console.error(`Could not remove ${scratch}:`, err.message);
  }
}
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => cleanUp().then(() => process.exit(1)));
}

const failed = [];
try {
  const staticServer = start(
    process.execPath,
    ["scripts/devStaticServer.mjs", String(devPort), "build/dev"],
    env,
  );
  await waitFor(`http://127.0.0.1:${devPort}/renderer/`, staticServer);

  // This suite launches its own copy of the app.
  if (!(await passes("renderer", await freePort()))) failed.push("renderer");

  // This one drives a browser against an app started here.
  const remoconPort = await freePort();
  const app = start(
    process.execPath,
    [
      "electron.js",
      ...(process.platform === "linux" ? ["--no-sandbox"] : []),
      "build/dev/main_/index.js",
      `--user-data-dir=${userData}`,
    ],
    { ...env, KARAFRIENDS_REMOCON_PORT: String(remoconPort) },
  );
  await waitFor(`http://127.0.0.1:${remoconPort}/`, app);
  if (!(await passes("remocon", remoconPort))) failed.push("remocon");
} catch (err) {
  console.error(err);
  failed.push("setup");
} finally {
  await cleanUp();
}

console.log(
  failed.length
    ? `WDIO FAILED: ${failed.join(", ")}`
    : "WDIO passed: renderer and remocon",
);
process.exit(failed.length ? 1 : 0);
