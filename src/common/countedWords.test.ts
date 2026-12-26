import { strict as assert } from "assert";
// Only importable with the prefix, which this tslint does not know.
import { test } from "node:test"; // tslint:disable-line:no-implicit-dependencies

import { readCountedWord, readNumber } from "./countedWords.ts";

test("reads a counted word the way it is said", () => {
  const cases: [string, string, string, string][] = [
    ["１", "人", "ニン", "ヒトリ"],
    ["４", "人", "ニン", "ヨニン"],
    ["１４", "人", "ニン", "ジュウヨニン"],
    ["３", "人組", "ニングミ", "サンニングミ"],
    ["２", "人組", "ニングミ", "フタリグミ"],
    ["一", "人前", "ニンマエ", "イチニンマエ"],
    ["２０", "歳", "サイ", "ハタチ"],
    ["１７", "歳", "サイ", "ジュウナナサイ"],
    ["３", "日間", "ニチカン", "ミッカカン"],
    ["１４", "日", "ニチ", "ジュウヨッカ"],
    ["３６５", "日", "ニチ", "サンビャクロクジュウゴニチ"],
    ["２４", "時間", "ジカン", "ニジュウヨジカン"],
    ["０", "時", "ジ", "レイジ"],
    ["９", "月", "ガツ", "クガツ"],
    ["１", "ヶ月", "カゲツ", "イッカゲツ"],
    ["２１", "世紀", "セイキ", "ニジュウイッセイキ"],
    ["１００", "回", "カイ", "ヒャッカイ"],
    ["１００万", "回", "カイ", "ヒャクマンカイ"],
    ["六", "本", "ホン", "ロッポン"],
    ["百万", "本", "ホン", "ヒャクマンボン"],
    ["何", "本", "ホン", "ナンボン"],
    ["三", "分間", "フンカン", "サンプンカン"],
    ["四", "分", "フン", "ヨンプン"],
    ["三", "匹", "ヒキ", "サンビキ"],
    ["１９９９", "年", "ネン", "センキュウヒャクキュウジュウキュウネン"],
    ["二〇〇〇", "年", "ネン", "ニセンネン"],
  ];

  for (const [count, word, reading, expected] of cases) {
    assert.equal(readCountedWord(count, word, reading), expected);
  }
});

test("leaves alone what it can't read for sure", () => {
  // "Two or three", a serial number, one too long, and a decimal.
  for (const count of ["二三", "００７", "１２３４５", "１．５", "数百", ""]) {
    assert.equal(readCountedWord(count, "日", "ニチ"), null);
  }

  assert.equal(readCountedWord("３", "", ""), null);
  assert.equal(readCountedWord("３", "色", "ショク"), null);
  assert.equal(readCountedWord("１", "日中", "ニッチュウ"), null);
  assert.equal(readCountedWord("３", "constructor", "constructor"), null);
});

test("reads a number that ends in a unit", () => {
  assert.equal(readNumber("１００万"), "ヒャクマン");
  assert.equal(readNumber("３千"), "サンゼン");
  assert.equal(readNumber("Ａ"), null);
});
