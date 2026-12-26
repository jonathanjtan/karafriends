import { strict as assert } from "assert";
// Only importable with the prefix, which this tslint does not know.
import { test } from "node:test"; // tslint:disable-line:no-implicit-dependencies

import {
  expandIterationMark,
  toPlainWidth,
  toRomanizableReading,
} from "./kana.ts";

test("writes half-width kana and full-width letters the usual way", () => {
  assert.equal(toPlainWidth("ﾊﾞﾝﾌﾟ ｵﾌﾞ ﾁｷﾝ"), "バンプ オブ チキン");
  assert.equal(toPlainWidth("ＡＫＢ４８～！"), "AKB48~!");
  assert.equal(toPlainWidth("あ゛…①夢"), "あ゛…①夢");
});

test("expands iteration marks", () => {
  assert.equal(expandIterationMark("ゞ", "す"), "ず");
  assert.equal(expandIterationMark("ゝ", "が"), "か");
});

test("spells out what WanaKana can't write", () => {
  const cases: [string, string][] = [
    // An old saved reading can still have the half-width kana.
    ["ｱｲﾄﾞﾙ", "アイドル"],
    ["バンプ・オブ・チキン", "バンプ オブ チキン"],
    ["らーめん", "ラーメン"],
    ["パーティー", "パーtii"],
    ["うぉーあいにー", "wooアイニー"],
    ["ヴァイオレット", "vaイオレット"],
    ["デュエット", "dyuエット"],
    ["バッファロー", "バffaロー"],
    ["ふぅ", "フゥ"],
    ["シェリー", "シェリー"],
    ["いすゞ", "イスズ"],
    ["Hello, せかい", "Hello, セカイ"],
    ["방탄소년단", "방탄소년단"],
  ];

  for (const [reading, expected] of cases) {
    assert.equal(toRomanizableReading(reading), expected);
  }
});
