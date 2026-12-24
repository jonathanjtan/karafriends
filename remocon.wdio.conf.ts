import { execFileSync } from "child_process";
import { writeFileSync } from "fs";

console.log(
  `Dev port: ${process.env.KARAFRIENDS_DEV_PORT}, remocon port: ${process.env.KARAFRIENDS_REMOCON_PORT}`,
);

// Set CHROME_BIN and CHROMEDRIVER_BIN to use a particular local install.
const { CHROME_BIN, CHROMEDRIVER_BIN } = process.env;

// The iOS run needs Xcode with the iPhone 15 / iOS 18.1 simulator.
const withSafari =
  process.platform === "darwin" && process.env.KARAFRIENDS_WDIO_SAFARI === "1";

export const config = {
  capabilities: [
    {
      browserName: "chrome",
      // With a given binary there is nothing to download.
      ...(CHROME_BIN ? {} : { browserVersion: "stable" }),
      ...(CHROMEDRIVER_BIN
        ? { "wdio:chromedriverOptions": { binary: CHROMEDRIVER_BIN } }
        : {}),
      "goog:chromeOptions": {
        ...(CHROME_BIN ? { binary: CHROME_BIN } : {}),
        args: [
          "--headless=new",
          ...(process.platform === "linux" ? ["--no-sandbox"] : []),
        ],
        mobileEmulation: {
          // Pixel 6-esque settings
          deviceMetrics: {
            width: 412,
            height: 915,
            pixelRatio: 2.625,
          },
          userAgent:
            "Mozilla/5.0 (Linux; Android 13; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Mobile Safari/537.36",
        },
      },
    },
    ...(withSafari
      ? [
          {
            browserName: "Safari",
            platformName: "iOS",
            "safari:deviceType": "iPhone",
            "safari:useSimulator": true,
          },
        ]
      : []),
  ],
  cacheDir: process.env.KARAFRIENDS_WDIO_CACHE,
  connectionRetryTimeout: 10 * 60 * 1000,
  framework: "mocha",
  // Both browsers drive the same app, so they take turns.
  maxInstances: 1,
  logLevel: "warn",
  mochaOpts: {
    timeout: 10 * 60 * 1000,
  },
  runner: "local",
  specs: ["tests/wdio/remocon/**"],
  // run.mjs reads this to tell a passed run from one that never started.
  onComplete: (_code: any, _config: any, _caps: any, results: any) => {
    const file = process.env.KARAFRIENDS_WDIO_RESULT;
    if (file) writeFileSync(file, JSON.stringify(results));
  },
  beforeSession: (_config: any, caps: any, _specs: any) => {
    if (caps["safari:useSimulator"] === true) {
      const udid = execFileSync(
        "xcrun",
        [
          "simctl",
          "create",
          "karafriendsIntegrationDevice",
          "com.apple.CoreSimulator.SimDeviceType.iPhone-15",
          "com.apple.CoreSimulator.SimRuntime.iOS-18-1",
        ],
        { encoding: "utf-8" },
      ).trim();
      execFileSync("xcrun", ["simctl", "bootstatus", udid, "-b"], {
        stdio: "inherit",
      });
      execFileSync(
        "xcrun",
        ["simctl", "launch", udid, "com.apple.mobilesafari"],
        {
          stdio: "inherit",
        },
      );
      caps["safari:deviceUDID"] = udid;
    }
  },
  afterSession: (_config: any, caps: any, _specs: any) => {
    if (caps["safari:useSimulator"] === true) {
      execFileSync("xcrun", ["simctl", "delete", caps["safari:deviceUDID"]], {
        stdio: "inherit",
      });
    }
  },
};
