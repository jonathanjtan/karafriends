import { strict as assert } from "assert";
// Only importable with the prefix, which this tslint does not know.
import { test } from "node:test"; // tslint:disable-line:no-implicit-dependencies

import { isCaptionCode } from "./captionCode.ts";

test("accepts the codes of plain and named caption tracks", () => {
  for (const code of [
    "ja",
    "fil",
    "en-US",
    "es-419",
    "zh-Hant",
    "zh-Hant-HK",
    "en-nP7-2PuUl7o",
    "ja--a_b--c12-",
  ]) {
    assert.ok(isCaptionCode(code), code);
  }
});

test("refuses options, patterns, lists and paths", () => {
  for (const code of [
    "",
    "e",
    "all",
    "-en",
    "--exec",
    ".*",
    "en.*",
    "en|ja",
    "en,ja",
    "en ja",
    "en\n",
    "en/../../x",
    "en-..\\x",
    "en-%(id)s",
    `en-${"a".repeat(61)}`,
  ]) {
    assert.ok(!isCaptionCode(code), code);
  }
});
