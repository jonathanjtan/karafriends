import { strict as assert } from "assert";
// Only importable with the prefix, which this tslint does not know.
import { test } from "node:test"; // tslint:disable-line:no-implicit-dependencies

import splitEmojis from "./splitEmojis.ts";

test("keeps joined emoji in one piece", () => {
  for (const emoji of [
    "🔥",
    "❤️",
    "🆓",
    "🇯🇵",
    "👍🏽",
    "☝🏽",
    "👨‍👩‍👧",
    "👩🏽‍🚀",
    "🏳️‍🌈",
    "❤️‍🔥",
    "🏴󠁧󠁢󠁥󠁮󠁧󠁿",
    "1️⃣",
    "#️⃣",
  ]) {
    assert.deepEqual(splitEmojis(emoji), [emoji]);
    assert.deepEqual(splitEmojis(`${emoji}${emoji}🎤`), [emoji, emoji, "🎤"]);
  }
});

test("separates neighbours and leaves the rest out", () => {
  assert.deepEqual(splitEmojis("🇯🇵🇰🇷, 👍 and 1 more ©"), ["🇯🇵", "🇰🇷", "👍"]);
  assert.deepEqual(splitEmojis("no emoji, 123"), []);
});
