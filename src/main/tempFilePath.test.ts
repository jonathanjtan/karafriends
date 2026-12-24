import { strict as assert } from "assert";
// Only importable with the prefix, which this tslint does not know.
import { test } from "node:test"; // tslint:disable-line:no-implicit-dependencies
import path from "path";

import { tempFilePath } from "./tempFilePath.ts";

const root = path.resolve("/tmp/kf");

test("decodes names, including ones with a stray percent sign", () => {
  assert.equal(
    tempFilePath(root, "/yt-%E3%81%82%20b.mp4"),
    path.join(root, "yt-あ b.mp4"),
  );
  for (const name of ["yt-ytsearch:100%.mp4", "yt-%zz.mp4", "yt-%ff.mp4"]) {
    assert.equal(tempFilePath(root, `/${name}`), path.join(root, name));
  }
});

test("stays inside the folder", () => {
  for (const url of [
    "/..%2F..%2Fetc%2Fpasswd",
    "/a%2F..%2F..%2Fx",
    "/%00",
    "/",
    "/..%2Fkf-other%2Fx",
  ]) {
    assert.equal(tempFilePath(root, url), null, url);
  }
});
