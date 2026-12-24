import { strict as assert } from "assert";
// Only importable with the prefix, which this tslint does not know.
import { test } from "node:test"; // tslint:disable-line:no-implicit-dependencies

import {
  isExcludedMusicVideoTitle,
  normalizeForTitleMatch,
} from "./titleMatch.ts";

test("full-width and ASCII spellings of a title compare equal", () => {
  for (const [a, b] of [
    ["TONIGHT，TONIGHT，TONIGHT", "tonight tonight tonight"],
    ["やってみよう！", "やってみよう!"],
    ["ＹＥＳ　ＯＲ　ＮＯ？", "yes or no?"],
    ["ｱｲﾄﾞﾙ", "アイドル"],
  ]) {
    assert.equal(normalizeForTitleMatch(a), normalizeForTitleMatch(b));
  }
});

test("keeps uploads of songs named after an excluded word", () => {
  for (const [songName, title] of [
    ["ミッドナイトドライブ", "ミッドナイトドライブ / 誰か【Official MV】"],
    ["Live Forever", "Oasis - Live Forever (Official Video)"],
    ["Live And Let Die", "Live and Let Die (Remastered)"],
    ["Undercover", "The Rolling Stones - Undercover [Official]"],
    ["Sped Up", "Sped Up (Official Video)"],
    ["リカバー", "リカバー　ＭＶ"],
    ["アイドル", "YOASOBI「アイドル」 Official Music Video"],
    ["Snow halation", "【PV】Snow halation「ラブライブ！」"],
    ["僕らは今のなかで", "僕らは今のなかで - Love Live! School Idol Project"],
    // Not in the name, but still not a live performance.
    ["夜", "夜 - ドライブミュージック"],
  ]) {
    assert.equal(isExcludedMusicVideoTitle(title, songName), false, title);
  }
});

test("still drops covers, lyric videos and live takes", () => {
  for (const [songName, title] of [
    ["Live Forever", "Oasis - Live Forever (Live at Knebworth)"],
    ["Live", "Live (Live at Budokan)"],
    ["Undercover", "Undercover - cover by someone"],
    ["ミッドナイトドライブ", "ミッドナイトドライブ ライブ映像"],
    ["アイドル", "アイドル 歌ってみた"],
    ["アイドル", "アイドル ＬＩＶＥ"],
    ["アイドル", "アイドル ワールドライブツアー"],
    ["アイドル", "アイドル バンドライブ映像"],
    ["Snow halation", "ラブライブ！ Snow halation ライブ映像"],
    ["Snow halation", "Love Live! Snow halation (live)"],
    // A name this short is inside the word that gives the cover away.
    ["アイドル", "YOASOBI アイドル (sped up)"],
    ["アイドル", "アイドル (Sped-Up Version)"],
    ["アイドル", "アイドル - YOASOBI (slowed + reverb)"],
    ["アイドル", "海外の反応 アイドル リアクション"],
    ["アイドル", "アイドル オルゴール"],
    ["E", "Acoustic cover of E"],
    ["Alive", "Alive - live session"],
  ]) {
    assert.equal(isExcludedMusicVideoTitle(title, songName), true, title);
  }
});
