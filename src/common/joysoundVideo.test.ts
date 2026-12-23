import { strict as assert } from "assert";
// Only importable with the prefix, which this tslint does not know.
import { test } from "node:test"; // tslint:disable-line:no-implicit-dependencies

import { joysoundVideoFilename } from "./joysoundVideo.ts";

test("names the synced, unsynced and default videos apart", () => {
  assert.equal(
    joysoundVideoFilename("1234", "abcdefghijk", true),
    "joysound-1234-abcdefghijk.mp4",
  );
  assert.equal(
    joysoundVideoFilename("1234", "abcdefghijk", false),
    "joysound-1234-abcdefghijk-nosync.mp4",
  );
  assert.equal(
    joysoundVideoFilename("1234", null, true),
    "joysound-1234-default.mp4",
  );
});

test("treats an absent sync flag as on and an empty video id as none", () => {
  assert.equal(
    joysoundVideoFilename("1234", "abcdefghijk", null),
    "joysound-1234-abcdefghijk.mp4",
  );
  assert.equal(
    joysoundVideoFilename("1234", "abcdefghijk", undefined),
    "joysound-1234-abcdefghijk.mp4",
  );
  assert.equal(
    joysoundVideoFilename("1234", "", false),
    "joysound-1234-default.mp4",
  );
});
