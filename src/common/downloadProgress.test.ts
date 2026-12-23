import { strict as assert } from "assert";
// Only importable with the prefix, which this tslint does not know.
import { test } from "node:test"; // tslint:disable-line:no-implicit-dependencies

import {
  downloadProgressText,
  DOWNLOAD_FAILED,
  DOWNLOAD_NOT_RUNNING,
} from "./downloadProgress.ts";

test("tells a failed download from a finished one", () => {
  assert.equal(
    downloadProgressText(DOWNLOAD_NOT_RUNNING),
    "Finished Downloading",
  );
  // The buttons key their reset off this word.
  assert.match(downloadProgressText(DOWNLOAD_FAILED), /Error/);
});

test("shows a running download", () => {
  assert.equal(downloadProgressText(0), "Downloading 0.0%");
  assert.equal(downloadProgressText(0.4567), "Downloading 45.7%");
  assert.equal(downloadProgressText(1), "Processing video");
});
