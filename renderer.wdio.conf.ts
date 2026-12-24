import { writeFileSync } from "fs";
import { dirname, resolve } from "path";
import { fileURLToPath } from "url";

const repoRoot = dirname(fileURLToPath(import.meta.url));

console.log(
  `Dev port: ${process.env.KARAFRIENDS_DEV_PORT}, remocon port: ${process.env.KARAFRIENDS_REMOCON_PORT}`,
);

export const config = {
  capabilities: [
    {
      browserName: "electron",
      "wdio:chromedriverOptions": {
        enableChromeLogs: true,
      },
      "wdio:electronServiceOptions": {
        appBinaryPath: process.env.KARAFRIENDS_WDIO_ELECTRON,
        appArgs: [
          `app=${resolve(repoRoot, "build", "dev", "main_", "index.js")}`,
          // CI runners and containers can't set up Electron's sandbox.
          ...(process.platform === "linux" ? ["no-sandbox"] : []),
          // Without this chromedriver picks its own userData directory, and
          // the app would not see the test config.
          `user-data-dir=${process.env.KARAFRIENDS_WDIO_USER_DATA}`,
        ],
      },
    },
  ],
  cacheDir: process.env.KARAFRIENDS_WDIO_CACHE,
  connectionRetryTimeout: 5 * 60 * 1000,
  framework: "mocha",
  // Run specs one at a time: each spec launches its own Electron app, and the
  // karafriends main process binds the remocon server on a fixed port, so two
  // concurrent instances collide (EADDRINUSE) and one exits.
  maxInstances: 1,
  logLevel: "warn",
  mochaOpts: {
    timeout: 5 * 60 * 1000,
  },
  runner: "local",
  services: ["electron"],
  specs: ["tests/wdio/renderer/**"],
  // run.mjs reads this to tell a passed run from one that never started.
  onComplete: (_code: any, _config: any, _caps: any, results: any) => {
    const file = process.env.KARAFRIENDS_WDIO_RESULT;
    if (file) writeFileSync(file, JSON.stringify(results));
  },
};
