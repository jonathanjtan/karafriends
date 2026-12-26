/* tslint:disable:no-bitwise */
import invariant from "ts-invariant";

import Kuroshiro from "kuroshiro";
import KuromojiAnalyzer, { AnalyzerResult } from "kuroshiro-analyzer-kuromoji";

import { toKatakana } from "wanakana";

import { RUBY_FONT_SIZE, RUBY_FONT_STROKE } from "../common/constants";
import { readCountedWord, readNumber } from "./countedWords";
import kanjiToReading from "./dictionary.json";
import { expandIterationMark } from "./kana";
import {
  TelopAnnotations,
  TelopBlock,
  TelopBreak,
  TelopLayout,
  TELOP_LAYOUT_VERSION,
} from "./telopLayout";

type DictionaryKanji = keyof typeof kanjiToReading;

export interface KuroshiroSingleton {
  kuroshiro: Kuroshiro;
  analyzer: KuromojiAnalyzer;
  analyzerInitPromise: Promise<void>;
}

export interface JoysoundPaletteColor {
  id: number;
  rgb: number[];
}

export interface JoysoundMetadata {
  musicName: string;
  artistName: string;
  lyricistName: string;
  composerName: string;
  musicNameReading: string;
  artistNameReading: string;
  fadeoutTime: number;
}

interface JoysoundLyricsChar {
  font: number;
  width: number;
  charCode: number;
  furiganaIndex: number;
}

interface JoysoundLyricsFurigana {
  length: number;
  xPos: number;
  chars: number[];
}

interface JoysoundLyricsRomaji {
  phrase: string;
  xPos: number;
  sourceWidth: number;
}

interface JoysoundScrollEvent {
  time: number;
  speed: number;
}

export interface JoysoundLyricsBlock {
  blockSize: number;
  flags: number;
  xPos: number;
  yPos: number;
  preFill: JoysoundPaletteColor;
  postFill: JoysoundPaletteColor;
  preBorder: JoysoundPaletteColor;
  postBorder: JoysoundPaletteColor;
  chars: JoysoundLyricsChar[];
  furigana: JoysoundLyricsFurigana[];
  romaji: JoysoundLyricsRomaji[];
  scrollEvents: JoysoundScrollEvent[];
  fadeinTime: number;
  fadeoutTime: number;
}

interface JoysoundTimelineEvent {
  currTime: number;
  payload: number[];
}

export interface JoysoundTelopData {
  metadata: JoysoundMetadata;
  lyrics: JoysoundLyricsBlock[];
  timeline: JoysoundTimelineEvent[];
}

const SUTEGANA = [
  "ぁ",
  "ぃ",
  "ぅ",
  "ぇ",
  "ぉ",
  "ゃ",
  "ゅ",
  "ょ",
  "ゎ",
  "ゕ",
  "ゖ",
];

const sjisDecoder = new TextDecoder("sjis");
const eucKrDecoder = new TextDecoder("euc-kr");

export function decodeJoysoundText(
  charCode: number,
  fontCode: number = 0,
  flags: number = 0,
): string {
  switch (fontCode) {
    case 0:
      return decodeSJIS(charCode, flags);
    case 1:
      return decodeEucKR(charCode);
      break;
    default:
      return decodeSJIS(charCode, flags);
  }
}

function decodeSJIS(charCode: number, flags: number): string {
  if (charCode <= 0xff) {
    return sjisDecoder.decode(new Uint8Array([charCode]));
  }

  if (flags === 255) {
    if (charCode === 0x819b) {
      return "♦";
    } else if (charCode === 0x819c) {
      return "♥";
    } else if (charCode === 0x819e) {
      return "♣";
    } else if (charCode === 0x819f) {
      return "♠";
    }
  }

  const bytes = new Uint8Array([Math.floor(charCode / 256), charCode % 256]);

  return sjisDecoder.decode(bytes);
}

function decodeEucKR(charCode: number): string {
  const bytes = new Uint8Array([Math.floor(charCode / 256), charCode % 256]);

  return eucKrDecoder.decode(bytes);
}

function isKatakanaUnicodeChar(unicodeChar: string) {
  const charCode = unicodeChar.charCodeAt(0);

  return charCode >= 0x30a0 && charCode <= 0x30ff;
}

function isKanaUnicodeChar(unicodeChar: string) {
  const charCode = unicodeChar.charCodeAt(0);

  return charCode >= 0x3040 && charCode <= 0x30ff;
}

function isKanjiUnicodeChar(unicodeChar: string) {
  return Kuroshiro.Util.hasKanji(unicodeChar) || unicodeChar === "々";
}

// Some JOYSOUND telops place literal space glyphs (half- or full-width)
// between characters purely for on-screen kerning (e.g. 少[space]年,
// still one word, 少年). Feeding those to kuromoji verbatim breaks its
// tokenization. A bare space is a hard boundary, so it saw 少 as a
// prefix and 年 as a separate noun instead of the compound 少年 (a real
// case: joysound-9630, block 1). Tokenization runs on the space-stripped
// text; every walk that steps tokenizedLyrics in lockstep with `chars`
// must skip these glyphs to stay aligned with it. See the `isSpaceUnicodeChar`
// guards in getMainRomajiBlocks, getNonKanaRomajiBlocks, and
// getTokenIndexByXPos.
function isSpaceUnicodeChar(unicodeChar: string) {
  return unicodeChar === " " || unicodeChar === "　";
}

// Advances the (tokenizedLyricsIndex, tokenizedLyricsCharIndex) walk by one
// character, rolling over to the next kuromoji token once the current one's
// surface form is exhausted. Shared by every walk that steps tokenizedLyrics
// in lockstep with a glyph loop (getMainRomajiBlocks, getTokenIndexByXPos,
// getNonKanaRomajiBlocks).
function advanceTokenPosition(
  tokenizedLyrics: AnalyzerResult[],
  tokenizedLyricsIndex: number,
  tokenizedLyricsCharIndex: number,
): [number, number] {
  tokenizedLyricsCharIndex += 1;

  if (
    tokenizedLyrics[tokenizedLyricsIndex].surface_form.length ===
    tokenizedLyricsCharIndex
  ) {
    tokenizedLyricsIndex += 1;
    tokenizedLyricsCharIndex = 0;
  }

  return [tokenizedLyricsIndex, tokenizedLyricsCharIndex];
}

function kanaReadingToRomaji(kanaReading: string) {
  // currPhrase mixes scripts glyph by glyph: a kuromoji token with
  // pronunciation data contributes katakana, one without (kuromoji has no
  // entry for it, common for onomatopoeia, e.g. ひゅるひゅるり in
  // HYURURIRAPAPPA) falls back to the literal hiragana source character.
  // kanaToRomaji only recognizes a small-kana digraph (ひゅ/ヒュ -> "hyu")
  // when both characters share a script. ヒ (katakana) + ゅ (hiragana)
  // romanizes as two morae, "hi" + "yu", instead of one. Normalize to a
  // single script first so a token-boundary script mismatch can't split a
  // digraph that direct-hiragana or direct-katakana readings render fine.
  //
  // passRomaji because furigana can already be Latin ("LOVE" over 愛), which
  // toKatakana would otherwise convert too, and lose letters doing it.
  // Kuroshiro turns only the first of a run of ー into a macron.
  const normalized = toKatakana(kanaReading, { passRomaji: true }).replace(
    /ー+/g,
    "ー",
  );

  if (normalized.slice(-1) === "ッ") {
    return Kuroshiro.Util.kanaToRomaji(normalized.slice(0, -1), "hepburn");
  } else if (normalized === "ンー") {
    return "n";
  }

  return Kuroshiro.Util.kanaToRomaji(normalized, "hepburn");
}

// Kuromoji reads 何 as ナニ before every particle, but it is なん before one that
// starts with t, d or n: 何だろう, 何でも, 何の, 何て. The に of 何にも is one only
// where that means "nothing": 何にもない, but なににも負けない.
function fixNanReadings(tokenizedLyrics: AnalyzerResult[]): void {
  tokenizedLyrics.forEach((token, i) => {
    const next = tokenizedLyrics[i + 1];
    const isNothing =
      next?.surface_form === "に" &&
      tokenizedLyrics[i + 2]?.surface_form === "も" &&
      !/^(負|代|替|換|変|か[えわ]|勝|ま[けさ]|縛|囚|とらわ|染|例|たと|屈|怯|動じ|似)/.test(
        tokenizedLyrics[i + 3]?.surface_form ?? "",
      );

    if (
      token.surface_form === "何" &&
      /^助(詞|動詞)$/.test(next?.pos) &&
      (isNothing || /^(?!など)[だでとのてな]/.test(next.surface_form))
    ) {
      token.reading = "ナン";
    }
  });
}

// Words that kuromoji reads the way prose means them, where lyrics hardly ever
// do. Those that sound the same whatever stands next to them are in
// dictionary.json.
function fixSungReadings(tokenizedLyrics: AnalyzerResult[]): void {
  tokenizedLyrics.forEach((token, i) => {
    const prev = tokenizedLyrics[i - 1];
    const next = tokenizedLyrics[i + 1];
    const afterNext = tokenizedLyrics[i + 2];

    switch (token.surface_form) {
      case "人":
        // アメリカ人 and 異国人, but 今人は, and 想い人 with びと.
        if (token.reading === "ジン") {
          if (/^(想い|思い|追い)$/.test(prev?.surface_form)) {
            token.reading = "ビト";
          } else if (
            prev?.pos !== "名詞" ||
            /^(副詞可能|代名詞)$/.test(prev.pos_detail_1)
          ) {
            token.reading = "ヒト";
          }
        }
        break;
      case "方":
        // あの方 is a person. この方がいい isn't.
        if (prev?.surface_form === "あの") {
          token.reading = "カタ";
        }
        break;
      case "娘":
        // あの娘
        if (/^[あこそ]の$/.test(prev?.surface_form)) {
          token.reading = "コ";
        }
        break;
      case "間":
        // 知らぬ間に and 瞬く間に, but この間 and 長い間.
        if (token.reading === "マ" && !/^(ぬ|瞬く)$/.test(prev?.surface_form)) {
          token.reading = "アイダ";
        }
        break;
      case "灯":
        // 灯をともす
        if (
          next?.surface_form === "を" &&
          /^(灯|とも|点|つけ)/.test(afterNext?.surface_form)
        ) {
          token.reading = "ヒ";
        }
        break;
      case "微":
        // 微笑み
        if (next?.surface_form === "笑み") {
          token.reading = "ホホ";
        }
        break;
      case "陽":
        // 木漏れ陽
        if (prev?.surface_form === "漏れ") {
          token.reading = "ビ";
        }
        break;
      case "木":
        if (next?.surface_form === "漏れ") {
          token.reading = "コ";
        }
        break;
      case "雨":
        // 一日中雨が
        if (token.reading === "ウ") {
          token.reading = "アメ";
        }
        break;
      case "葉":
        // 四つ葉
        if (prev?.surface_form === "四つ") {
          token.reading = "バ";
        }
        break;
      case "桜":
        // 千本桜
        if (prev?.surface_form === "千本") {
          token.reading = "ザクラ";
        }
        break;
      case "処":
        // 在り処
        if (prev?.surface_form === "在り") {
          token.reading = "カ";
        }
        break;
      case "一生":
        // Kuromoji takes 一生君を for a man called かずお.
        if (token.pos_detail_2 === "人名") {
          token.reading = "イッショウ";
          token.pos_detail_2 = "*";
        }
        break;
      case "碧":
      case "朱":
        // 碧い, 朱く
        if (/^[いくき]$/.test(next?.surface_form)) {
          token.reading = token.surface_form === "碧" ? "アオ" : "アカ";
        }
        break;
      case "誰":
        // 誰が為に
        if (
          next?.surface_form === "が" &&
          /^(為|ため)$/.test(afterNext?.surface_form)
        ) {
          token.reading = "タ";
        }
        break;
      case "君":
        // くん after a name (太郎君), but きみ in 今日君に.
        if (token.reading === "クン" && prev?.pos_detail_2 !== "人名") {
          token.reading = "キミ";
        }
        break;
      case "今":
        // The こん of 今大会. 今心に is いま.
        if (token.reading === "コン") {
          token.reading = "イマ";
        }
        break;
      case "色":
        // 恋色, 何色. The しょく of 三色 is a counter.
        if (token.reading === "ショク" && !isCounterToken(token)) {
          token.reading = "イロ";
        }
        break;
      case "側":
        // 君の側に and ずっと側に are そば, 向こう側 is がわ.
        if (!prev || /^(助詞|副詞)$/.test(prev.pos)) {
          token.reading = "ソバ";
        }
        break;
      case "愛":
        // 愛おしい
        if (next?.surface_form.startsWith("おし")) {
          token.reading = "イト";
        }
        break;
      case "夜":
        // 夜が明ける, 夜更かし, 夜ごと
        if (
          /^(更|ごと$)/.test(next?.surface_form) ||
          (/^[がも]$/.test(next?.surface_form) &&
            /^(明け|更け)/.test(afterNext?.surface_form))
        ) {
          token.reading = "ヨ";
        }
        break;
      case "着":
        // 辿り着いた
        if (prev?.surface_form === "辿り") {
          token.reading = "ツ";
        }
        break;
    }
  });
}

// Kuromoji reads a number digit by digit and its counter as it stands alone:
// 三本 as サンホン, １０年 as イチゼロネン. The two become one word here, so that
// the digits, which are in no romaji otherwise, get theirs together with it.
function joinCountedWords(tokenizedLyrics: AnalyzerResult[]): void {
  for (let start = 0; start < tokenizedLyrics.length; start++) {
    let end = start;
    while (tokenizedLyrics[end]?.pos_detail_1 === "数") {
      end += 1;
    }

    if (end === start) {
      continue;
    }

    const count = tokenizedLyrics
      .slice(start, end)
      .map((word) => word.surface_form)
      .join("");
    const next = tokenizedLyrics[end];
    let reading: string | null = null;

    if (
      // The 5 of 1.5.
      !/[.,．，]$/.test(tokenizedLyrics[start - 1]?.surface_form ?? "") &&
      // じゅうぶん
      !(count === "十" && next?.surface_form === "分")
    ) {
      reading = readCountedWord(
        count,
        next?.surface_form ?? "",
        next?.reading ?? "",
      );

      if (reading !== null) {
        end += 1;
      } else if (/[０-９][十百千万億]+$/.test(count)) {
        reading = readNumber(count);
      }
    }

    if (reading !== null) {
      tokenizedLyrics.splice(start, end - start, {
        ...tokenizedLyrics[start],
        surface_form: tokenizedLyrics
          .slice(start, end)
          .map((word) => word.surface_form)
          .join(""),
        reading,
        pronunciation: reading,
        pos_detail_1: "一般",
      });
    } else {
      start = end - 1;
    }
  }
}

// Kuromoji splits the words with 々 that it doesn't know and has no reading for
// the mark: 神々 is 神 and 々. The mark repeats the kanji before it, and voices
// its first kana (かみがみ) unless it has a voiced kana already. Two marks repeat
// two characters as they are (馬鹿々々しい). One that can't be resolved reads as
// nothing, so that it doesn't end up in the romaji.
function fixIterationMarkReadings(tokenizedLyrics: AnalyzerResult[]): void {
  const isMark = (token: AnalyzerResult | undefined) =>
    token?.surface_form === "々";

  // Kuromoji joins the mark to the symbols around it (花々♪ is 花 and 々♪).
  tokenizedLyrics.splice(
    0,
    tokenizedLyrics.length,
    ...tokenizedLyrics.flatMap((token) =>
      token.reading
        ? [token]
        : token.surface_form
            .split(/(々)/)
            .filter((part) => part !== "")
            .map((part) => ({ ...token, surface_form: part })),
    ),
  );

  tokenizedLyrics.forEach((token, i) => {
    const reading = tokenizedLyrics[i - 1]?.reading;

    if (!isMark(token) || isMark(tokenizedLyrics[i - 1])) {
      return;
    }

    const markCount = isMark(tokenizedLyrics[i + 1]) ? 2 : 1;

    if (!reading || tokenizedLyrics[i - 1].surface_form.length !== markCount) {
      for (let j = i; isMark(tokenizedLyrics[j]); j++) {
        tokenizedLyrics[j].reading = "";
      }
      return;
    }

    if (markCount === 2) {
      token.reading = reading;
      tokenizedLyrics[i + 1].reading = "";
    } else {
      const canVoice =
        /^[カ-トハ-ホ]/.test(reading) &&
        !reading.normalize("NFD").includes("\u3099");

      token.reading = canVoice
        ? expandIterationMark("ヾ", reading) + reading.slice(1)
        : reading;
    }
  });
}

// Includes the 第 of 第一, which kuromoji calls 数接続.
function isNumberToken(token: AnalyzerResult | undefined): boolean {
  return token?.pos_detail_1.startsWith("数") ?? false;
}

function isCounterToken(token: AnalyzerResult | undefined): boolean {
  return token?.pos_detail_2 === "助数詞";
}

// The longest dictionary.json entry that starts at a word, and the word it ends
// before. The file has the words kuromoji gets wrong, many of them by splitting
// them (二人 into ニ and ニン).
function findDictionaryEntry(
  tokenizedLyrics: AnalyzerResult[],
  start: number,
  end: number,
  standsAlone: boolean,
): { reading: string; end: number } | null {
  const token = tokenizedLyrics[start];
  const followsNumber = isNumberToken(tokenizedLyrics[start - 1]);
  // The 二人 in 十二人 isn't ふたり.
  const isInsideNumber = followsNumber && isNumberToken(token);

  for (let i = end; i > start + 1 && !isInsideNumber; i--) {
    const phrase = tokenizedLyrics
      .slice(start, i)
      .map((word) => word.surface_form)
      .join("");

    if (phrase in kanjiToReading) {
      return { reading: kanjiToReading[phrase as DictionaryKanji], end: i };
    }
  }

  // An entry for a single word ignores the words around it. Kuromoji knows
  // better inside a compound, and for numbers and their counters (３人, ４月).
  const isCounted =
    (followsNumber && isCounterToken(token)) ||
    (isNumberToken(token) && isCounterToken(tokenizedLyrics[start + 1]));

  return (standsAlone || !token.reading) &&
    !isCounted &&
    token.surface_form in kanjiToReading
    ? {
        reading: kanjiToReading[token.surface_form as DictionaryKanji],
        end: start + 1,
      }
    : null;
}

// Reads the kanji words from `start` up to `end`.
function kanjiTokensToRomaji(
  tokenizedLyrics: AnalyzerResult[],
  start: number,
  end: number,
): string {
  let reading = "";
  let index = start;

  while (index < end) {
    const token = tokenizedLyrics[index];
    const entry = findDictionaryEntry(
      tokenizedLyrics,
      index,
      end,
      end - start === 1,
    );

    // The pronunciation would write long vowels as ー, so 放課後 as hōkago next
    // to a がっこう that reads gakkou. No reading means a word kuromoji doesn't
    // know. Its kanji stay in the romaji row.
    reading += entry?.reading ?? token.reading ?? token.surface_form;
    index = entry?.end ?? index + 1;
  }

  return kanaReadingToRomaji(reading);
}

// The kanji words that JOYSOUND's ruby doesn't cover. One with ruby over every
// kanji keeps it, whatever stands next to it: ruby is where a song says that
// 永遠 is sung とわ.
function getUnreadTokens(
  chars: JoysoundLyricsChar[],
  tokenizedLyrics: AnalyzerResult[],
): Set<number> {
  const unreadTokens = new Set<number>();

  let tokenizedLyricsIndex = 0;
  let tokenizedLyricsCharIndex = 0;

  for (const char of chars) {
    const unicodeChar = decodeJoysoundText(char.charCode, char.font);

    if (isSpaceUnicodeChar(unicodeChar)) {
      continue;
    }

    if (
      isKanjiUnicodeChar(unicodeChar) &&
      char.font === 0 &&
      char.furiganaIndex < 0 &&
      // The ヶ of 三ヶ月 and 茅ヶ崎 is read along with the kanji.
      !Kuroshiro.Util.hasKana(
        tokenizedLyrics[tokenizedLyricsIndex].surface_form.replace(
          /[ヶヵケ]|[かカ](?=月)/g,
          "",
        ),
      )
    ) {
      unreadTokens.add(tokenizedLyricsIndex);
    } else if (
      // ３つ has no kanji, but its digit is part of みっつ.
      char.furiganaIndex < 0 &&
      /^[１-９]つ$/.test(tokenizedLyrics[tokenizedLyricsIndex].surface_form) &&
      tokenizedLyrics[tokenizedLyricsIndex].reading &&
      tokenizedLyricsCharIndex === 0
    ) {
      unreadTokens.add(tokenizedLyricsIndex);
    }

    [tokenizedLyricsIndex, tokenizedLyricsCharIndex] = advanceTokenPosition(
      tokenizedLyrics,
      tokenizedLyricsIndex,
      tokenizedLyricsCharIndex,
    );
  }

  return unreadTokens;
}

// The ヶ (or ヵ, or a full-size ケ) in front of a kanji is not け. It is か when
// counting (三ヶ月) and が in a name (茅ヶ崎). Returns null for any other glyph,
// and "" for one that ruby over the whole word already reads.
function getSmallKeReading(
  chars: JoysoundLyricsChar[],
  index: number,
  token: AnalyzerResult,
): string | null {
  const isGlyph = (char: JoysoundLyricsChar) =>
    !isSpaceUnicodeChar(decodeJoysoundText(char.charCode, char.font));
  const prev = chars.slice(0, index).reverse().find(isGlyph);
  const next = chars.slice(index + 1).find(isGlyph);

  if (!prev || !next) {
    return null;
  }

  const unicodeChar = decodeJoysoundText(chars[index].charCode);
  const prevUnicodeChar = decodeJoysoundText(prev.charCode, prev.font);

  if (
    !(
      /[ヶヵ]/.test(unicodeChar) ||
      (unicodeChar === "ケ" && !isKanaUnicodeChar(prevUnicodeChar))
    ) ||
    !isKanjiUnicodeChar(decodeJoysoundText(next.charCode, next.font))
  ) {
    return null;
  }

  if (prev.furiganaIndex >= 0 && prev.furiganaIndex === next.furiganaIndex) {
    return "";
  }

  const isCounting =
    unicodeChar === "ヵ" ||
    isCounterToken(token) ||
    (/[一二三四五六七八九十百千数何0-9０-９]/.test(prevUnicodeChar) &&
      !token.reading?.includes("ガ"));

  return isCounting ? "か" : "が";
}

// fixSungReadings for the words with okurigana, whose kanji are read from what
// Kuroshiro returns.
const SUNG_OKURIGANA_READINGS: [RegExp, string][] = [
  // 愛し方, but いとし in 愛し君へ.
  [/愛¬いと¬(?=し方)/g, "愛¬あい¬"],
  [/(?<=抱¬)いだ(?=¬き寄)/g, "だ"],
  // 変わり行く, 去り行く and 街行く人, but いく in 会いに行く and 連れて行く.
  [/(?<=¬(?:わ|が)?[えけせめれぎきしちみり]行¬)い(?=¬く)/g, "ゆ"],
  [/(?<=[街道]¬[^¬]+¬行¬)い(?=¬く人)/g, "ゆ"],
  [/(?<=行¬)い(?=¬き交)/g, "ゆ"],
  // 泡が弾けて, but ギターが弾けたら.
  [
    /(?<!(?:ギター|ピアノ|ベース|バイオリン|曲¬きょく¬)[がをは]?)弾¬ひ¬(?=け[てた飛])/g,
    "弾¬はじ¬",
  ],
  [/(?<=瞬¬)まばた(?=¬く)/g, "またた"],
  [/(?<=歪¬)いが(?=¬)/g, "ゆが"],
  [/(?<=見惚¬)みほ(?=¬れ)/g, "みと"],
  [/(?<=人¬にん¬暮¬)く(?=¬らし)/g, "ぐ"],
  [/(?<=木¬)こ(?=¬の下¬)/g, "き"],
  [/(?<=四¬)よっ(?=¬つ葉)/g, "よ"],
  [/(?<=一目¬ひとめ¬惚¬)ほ(?=¬れ)/g, "ぼ"],
];

// The lyrics with the reading of its kanji behind each word: 走¬はし¬って.
async function getOkuriganaLyrics(
  kuroshiro: Kuroshiro,
  rawLyrics: string,
  tokenizedLyrics: AnalyzerResult[],
): Promise<string> {
  // Kuroshiro joins 走っ to the word after it and can't tell the readings of
  // 走っ人々 apart, so that 人々 is in the romaji twice. It gets the two one by
  // one.
  const pieces = [""];
  let rawIndex = 0;

  tokenizedLyrics.forEach((token, i) => {
    let end = rawIndex;

    for (let length = 0; length < token.surface_form.length; end++) {
      length += isSpaceUnicodeChar(rawLyrics.charAt(end)) ? 0 : 1;
    }

    pieces[pieces.length - 1] += rawLyrics.slice(rawIndex, end);
    rawIndex = end;

    const nextChar = tokenizedLyrics[i + 1]?.surface_form.charAt(0) ?? "";

    if (
      /[っッ]$/.test(token.surface_form) &&
      (isKanjiUnicodeChar(nextChar) || /[０-９]/.test(nextChar))
    ) {
      pieces.push("");
    }
  });

  pieces[pieces.length - 1] += rawLyrics.slice(rawIndex);

  let okuriganaLyrics = "";

  for (const piece of pieces) {
    // It also puts the word after 走っ into a RegExp unescaped. A half-width
    // bracket there throws, which costs every line of the song its romaji, so
    // the symbols a RegExp treats as its own are made full-width.
    okuriganaLyrics += await kuroshiro.convert(
      piece.replace(/[$(-+?[-^{|}]/g, toFullWidth),
      {
        mode: "okurigana",
        to: "hiragana",
        delimiter_start: "¬",
        delimiter_end: "¬",
      },
    );
  }

  return SUNG_OKURIGANA_READINGS.reduce(
    (lyrics, [pattern, reading]) => lyrics.replace(pattern, reading),
    okuriganaLyrics,
  );
}

// The fixed part of a lyrics block, up to its first glyph.
const LYRICS_BLOCK_HEADER_SIZE = 14;

// Stands for the consonant of a kanji that has no ruby (真っ赤). Its reading is
// only known once every block is, see resolvePendingSokuon.
const PENDING_SOKUON = "っ";

// っ doubles the consonant of whatever is sung next, which can be in another
// romaji block: the next ruby annotation, or a kana after a kanji's ruby.
// Returns that consonant, for the block holding the っ to end in.
function getSokuonConsonant(
  chars: JoysoundLyricsChar[],
  furigana: JoysoundLyricsFurigana[],
  nextIndex: number,
): string {
  for (let i = nextIndex; i < chars.length; i++) {
    const unicodeChar = decodeJoysoundText(chars[i].charCode, chars[i].font);

    if (isSpaceUnicodeChar(unicodeChar)) {
      continue;
    }

    const ruby = furigana[chars[i].furiganaIndex];
    const reading = ruby
      ? ruby.chars.map((charCode) => decodeJoysoundText(charCode)).join("")
      : unicodeChar;

    if (!isKanaUnicodeChar(reading)) {
      return isKanjiUnicodeChar(reading) ? PENDING_SOKUON : "";
    }

    return getFirstConsonant(kanaReadingToRomaji(reading));
  }

  return "";
}

function getFirstConsonant(romaji: string): string {
  const consonant = romaji.charAt(0);

  // Hepburn writes っち as "tchi".
  if (consonant === "c") {
    return "t";
  }

  return /[bdfghjkmnprstvz]/.test(consonant) ? consonant : "";
}

function resolvePendingSokuon(romaji: JoysoundLyricsRomaji[]): void {
  const sorted = [...romaji].sort((a, b) => a.xPos - b.xPos);

  sorted.forEach((block, i) => {
    if (block.phrase.endsWith(PENDING_SOKUON)) {
      const next = sorted.slice(i + 1).find(({ phrase }) => phrase !== "");

      block.phrase =
        block.phrase.slice(0, -PENDING_SOKUON.length) +
        getFirstConsonant(next?.phrase ?? "");
    }
  });
}

// Hepburn marks a ん before a vowel or y, so it can't be read as な or にゃ.
function needsApostrophe(before: string, after: string): boolean {
  return before.endsWith("n") && /^[aiueoyāīūēō]/.test(after);
}

// The ruby annotations that sit over kana alone, and so replace their reading.
// One that is only wide enough to spill off a kanji doesn't.
function getKanaOnlyRubies(chars: JoysoundLyricsChar[]): Set<number> {
  const rubies = new Set<number>();
  const mixed = new Set<number>();

  for (const char of chars) {
    const unicodeChar = decodeJoysoundText(char.charCode, char.font);

    (isKanaUnicodeChar(unicodeChar) ? rubies : mixed).add(char.furiganaIndex);
  }

  mixed.add(-1).forEach((furiganaIndex) => rubies.delete(furiganaIndex));

  return rubies;
}

// The full-width form of an ASCII character.
function toFullWidth(char: string): string {
  return String.fromCharCode(char.charCodeAt(0) + 0xfee0);
}

function getRawLyrics(chars: JoysoundLyricsChar[]): string {
  let lyrics = "";

  for (const char of chars) {
    // A code that isn't valid text decodes to two characters. The walks over
    // the lyrics count one for each glyph, and skip none but the plain spaces.
    const unicodeChar = decodeJoysoundText(char.charCode, char.font);
    const firstChar = unicodeChar.charAt(0);

    lyrics +=
      /[\s\u0000-\u001f]/.test(firstChar) && !isSpaceUnicodeChar(unicodeChar)
        ? "\ufffd"
        : firstChar;
  }

  return lyrics;
}

function getMainRomajiBlocks(
  chars: JoysoundLyricsChar[],
  furigana: JoysoundLyricsFurigana[],
  tokenizedLyrics: AnalyzerResult[],
  unreadTokens: Set<number>,
  wordSegmentation: boolean,
): JoysoundLyricsRomaji[] {
  const mainRomajiBlocks = [];

  let currXPos = 0;
  let currPhrase = "";
  let currPhraseWidth = 0;
  let prevGlyph = null;
  // Which tokenizedLyrics index the previous glyph belonged to, so
  // wordSegmentation can tell a same-word mora transition (glue) apart from
  // a word-boundary one (flush). Read at the bottom of the loop body, before
  // tokenizedLyricsIndex advances past a glyph that completed its token.
  // See the comment below on why that ordering makes it "current at time of
  // use" for the *next* iteration's prevUnicodeChar.
  let prevGlyphTokenIndex: number | null = null;

  let tokenizedLyricsIndex = 0;
  let tokenizedLyricsCharIndex = 0;

  const kanaOnlyRubies = getKanaOnlyRubies(chars);

  for (const [glyphIndex, currGlyph] of chars.entries()) {
    const unicodeChar = decodeJoysoundText(currGlyph.charCode, currGlyph.font);
    const hasOwnRuby = kanaOnlyRubies.has(currGlyph.furiganaIndex);
    const prevUnicodeChar =
      prevGlyph !== null
        ? decodeJoysoundText(prevGlyph.charCode, prevGlyph.font)
        : null;

    // Without this, every kana glyph flushes as its own single-mora block
    // (see the four unconditional checks below) and only reads as one word
    // because adjacent blocks are drawn with zero gap. In word-segmentation
    // mode, mora kuromoji tokenized as the same word (e.g. ある, もの) stay
    // glued into one block instead, so あるもの renders as "aru" + "mono"
    // (two independently-positioned blocks) rather than one "arumono" run.
    // Katakana is deliberately excluded, because IPADIC is known to shatter
    // loanwords/proper nouns into bogus sub-word tokens (see the 涼宮
    // tokenizer note in nameYomi resolution), so katakana runs keep the
    // existing blanket glue below instead of trusting kuromoji's split.
    const isContinuationOfSameKanaWord =
      wordSegmentation &&
      prevUnicodeChar !== null &&
      isKanaUnicodeChar(prevUnicodeChar) &&
      isKanaUnicodeChar(unicodeChar) &&
      !(
        isKatakanaUnicodeChar(prevUnicodeChar) &&
        isKatakanaUnicodeChar(unicodeChar)
      ) &&
      tokenizedLyricsIndex === prevGlyphTokenIndex;

    if (
      prevUnicodeChar !== null &&
      isKanaUnicodeChar(prevUnicodeChar) &&
      (hasOwnRuby ||
        unicodeChar === "・" ||
        (!(isKanaUnicodeChar(unicodeChar) && prevUnicodeChar === "っ") &&
          !SUTEGANA.includes(unicodeChar) &&
          !(
            isKatakanaUnicodeChar(prevUnicodeChar) &&
            isKatakanaUnicodeChar(unicodeChar)
          ) &&
          unicodeChar !== "ー" &&
          !isContinuationOfSameKanaWord))
    ) {
      let phrase = kanaReadingToRomaji(currPhrase);

      if (/[っッ]$/.test(currPhrase)) {
        phrase += getSokuonConsonant(chars, furigana, glyphIndex);
      } else if (
        /[んン]$/.test(currPhrase) &&
        unicodeChar !== "を" &&
        needsApostrophe(phrase, kanaReadingToRomaji(unicodeChar))
      ) {
        phrase += "'";
      }

      mainRomajiBlocks.push({
        phrase,
        xPos: currXPos,
        sourceWidth: currPhraseWidth,
      });

      currXPos += currPhraseWidth;
      currPhrase = "";
      currPhraseWidth = 0;
    }

    const smallKeReading = getSmallKeReading(
      chars,
      glyphIndex,
      tokenizedLyrics[tokenizedLyricsIndex],
    );

    if (
      !isKanaUnicodeChar(unicodeChar) ||
      unicodeChar === "・" ||
      hasOwnRuby ||
      smallKeReading === "" ||
      unreadTokens.has(tokenizedLyricsIndex)
    ) {
      currXPos += currGlyph.width;
    } else {
      if (
        /[ゝゞヽヾ]/.test(unicodeChar) &&
        prevUnicodeChar !== null &&
        /[ぁ-ゖァ-ヺ]/.test(prevUnicodeChar)
      ) {
        currPhrase += expandIterationMark(unicodeChar, prevUnicodeChar);
      } else if (smallKeReading !== null) {
        currPhrase += smallKeReading;
      } else if (
        tokenizedLyrics[tokenizedLyricsIndex].pronunciation &&
        // Kuromoji respells some words (ヴェ as ベ). A reading of another
        // length can't be indexed by position in the surface form.
        tokenizedLyrics[tokenizedLyricsIndex].pronunciation.length ===
          tokenizedLyrics[tokenizedLyricsIndex].surface_form.length &&
        !Kuroshiro.Util.hasKanji(
          tokenizedLyrics[tokenizedLyricsIndex].surface_form,
        ) &&
        tokenizedLyrics[tokenizedLyricsIndex].pronunciation[
          tokenizedLyricsCharIndex
        ] !== undefined &&
        tokenizedLyrics[tokenizedLyricsIndex].pronunciation[
          tokenizedLyricsCharIndex
        ] !== "ー" &&
        !(
          tokenizedLyricsIndex === 0 &&
          /^[はへ]$/.test(tokenizedLyrics[tokenizedLyricsIndex].surface_form)
        )
      ) {
        currPhrase +=
          tokenizedLyrics[tokenizedLyricsIndex].pronunciation[
            tokenizedLyricsCharIndex
          ];
      } else if (
        tokenizedLyrics[tokenizedLyricsIndex].pronunciation &&
        tokenizedLyrics[tokenizedLyricsIndex].surface_form.length > 1 &&
        tokenizedLyricsCharIndex ===
          tokenizedLyrics[tokenizedLyricsIndex].surface_form.length - 1 &&
        tokenizedLyrics[tokenizedLyricsIndex].surface_form.slice(-1) === "は"
      ) {
        currPhrase +=
          tokenizedLyrics[tokenizedLyricsIndex].pronunciation.slice(-1);
      } else {
        currPhrase += unicodeChar;
      }

      currPhraseWidth += currGlyph.width;
    }

    // Kerning-only space glyphs were stripped before tokenization (see
    // isSpaceUnicodeChar), so they don't occupy a tokenizedLyrics position
    // and are invisible to it here too, so skip updating prevGlyph/the token
    // walk, or a space would (a) make the next char's prevUnicodeChar
    // non-kana and suppress a flush that should still happen, and (b) drift
    // this walk out of alignment with tokenizedLyrics.
    if (!isSpaceUnicodeChar(unicodeChar)) {
      prevGlyph = currGlyph;
      prevGlyphTokenIndex = tokenizedLyricsIndex;

      [tokenizedLyricsIndex, tokenizedLyricsCharIndex] = advanceTokenPosition(
        tokenizedLyrics,
        tokenizedLyricsIndex,
        tokenizedLyricsCharIndex,
      );
    }
  }

  if (currPhrase) {
    mainRomajiBlocks.push({
      phrase: kanaReadingToRomaji(currPhrase),
      xPos: currXPos,
      sourceWidth: currPhraseWidth,
    });
  }

  return mainRomajiBlocks;
}

function getFuriganaRomajiBlocks(
  chars: JoysoundLyricsChar[],
  furigana: JoysoundLyricsFurigana[],
): JoysoundLyricsRomaji[] {
  const furiganaRomajiBlocks = [];

  for (const [furiganaIndex, furiganaBlock] of furigana.entries()) {
    const furiganaPhrase = furiganaBlock.chars
      .map((charCode) => decodeJoysoundText(charCode))
      .join("");

    let romajiPhrase = kanaReadingToRomaji(furiganaPhrase);

    if (/[っッ]$/.test(furiganaPhrase)) {
      let nextIndex = chars.length;
      chars.forEach((char, i) => {
        if (char.furiganaIndex === furiganaIndex) nextIndex = i + 1;
      });
      romajiPhrase += getSokuonConsonant(chars, furigana, nextIndex);
    }

    furiganaRomajiBlocks.push({
      phrase: romajiPhrase,
      xPos: furiganaBlock.xPos,
      sourceWidth:
        furiganaPhrase.length * (RUBY_FONT_SIZE + RUBY_FONT_STROKE * 2),
    });
  }

  return furiganaRomajiBlocks;
}

// JOYSOUND furigana is authored per source character. A two-kanji word like
// 天使 gets two separate furigana entries (天→てん, 使→し), not one spanning
// the compound, so getFuriganaRomajiBlocks above always emits one romaji
// block per entry ("ten" + "shi") regardless of word boundaries. Worse, a
// token can straddle block *types* entirely: 知らない tokenizes as 知ら
// (mixed kanji+kana) + ない, so its kanji half renders via furigana ("shi")
// and its kana half via getMainRomajiBlocks ("ra"), two unrelated builder
// functions that don't know about each other.
//
// This maps every glyph's on-screen xPos to the kuromoji token index covering
// it, so mergeRomajiByWord can glue same-token blocks together regardless of
// which function produced them. Two positions count per glyph: its place in
// the main text row and, if it sits under furigana, that ruby annotation's own
// xPos (a separate coordinate authored independently in the telop, not
// derivable from the glyph's position).
function getTokenIndexByXPos(
  chars: JoysoundLyricsChar[],
  furigana: JoysoundLyricsFurigana[],
  tokenizedLyrics: AnalyzerResult[],
): Map<number, number> {
  const xPosToTokenIndex = new Map<number, number>();

  let tokenizedLyricsIndex = 0;
  let tokenizedLyricsCharIndex = 0;
  let currXPos = 0;

  for (const char of chars) {
    const unicodeChar = decodeJoysoundText(char.charCode, char.font);
    const isSpace = isSpaceUnicodeChar(unicodeChar);

    if (!isSpace) {
      xPosToTokenIndex.set(currXPos, tokenizedLyricsIndex);

      // furiganaIndex can hold getNonKanaRomajiBlocks' 6969 marker (its
      // "handled via dictionary" sentinel) rather than a real index into
      // `furigana`. Those glyphs have no ruby annotation to map, so only
      // in-bounds indices count (crashed on 愛をこめて花束を's
      // ruby-less 二人 otherwise).
      if (char.furiganaIndex >= 0 && char.furiganaIndex < furigana.length) {
        xPosToTokenIndex.set(
          furigana[char.furiganaIndex].xPos,
          tokenizedLyricsIndex,
        );
      }
    }

    currXPos += char.width;

    // Kerning-only space glyphs were stripped before tokenization (see
    // isSpaceUnicodeChar), so skip them here too, or this walk drifts out of
    // alignment with tokenizedLyrics.
    if (isSpace) {
      continue;
    }

    [tokenizedLyricsIndex, tokenizedLyricsCharIndex] = advanceTokenPosition(
      tokenizedLyrics,
      tokenizedLyricsIndex,
      tokenizedLyricsCharIndex,
    );
  }

  return xPosToTokenIndex;
}

// Glues adjacent romaji blocks (on-screen xPos order, across all four
// builder functions above) into one when they belong to the same kuromoji
// token, e.g. 天使's "ten" + "shi" -> "tenshi", or 知らない's furigana
// "shi" + kana "ra" (+ the separate token ない, left alone) -> "shira" +
// "nai". Must run after deleteOverwrittenFuriganaRomaji, which relies on
// the pre-merge 1:1 correspondence between a raw furiganaRomaji array and
// `furigana`.
function mergeRomajiByWord(
  romaji: JoysoundLyricsRomaji[],
  xPosToTokenIndex: Map<number, number>,
): JoysoundLyricsRomaji[] {
  const sorted = [...romaji].sort((a, b) => a.xPos - b.xPos);
  const merged: JoysoundLyricsRomaji[] = [];
  let prevTokenIndex: number | undefined;

  for (const block of sorted) {
    const tokenIndex = xPosToTokenIndex.get(block.xPos);
    const prevBlock = merged[merged.length - 1];

    if (
      prevBlock !== undefined &&
      tokenIndex !== undefined &&
      tokenIndex === prevTokenIndex
    ) {
      if (needsApostrophe(prevBlock.phrase, block.phrase)) {
        prevBlock.phrase += "'";
      }
      prevBlock.phrase += block.phrase;
      prevBlock.sourceWidth += block.sourceWidth;
    } else {
      merged.push({ ...block });
    }

    prevTokenIndex = tokenIndex;
  }

  return merged;
}

function getNonKanaRomajiBlocks(
  chars: JoysoundLyricsChar[],
  tokenizedLyrics: AnalyzerResult[],
  unreadTokens: Set<number>,
): JoysoundLyricsRomaji[] {
  const fillerRomajiBlocks = [];

  let currXPos = 0;
  // The first token of the run of unread words being collected.
  let phraseStart: number | null = null;
  let currPhraseWidth = 0;

  let tokenizedLyricsIndex = 0;
  let tokenizedLyricsCharIndex = 0;

  for (const currGlyph of chars) {
    const unicodeChar = decodeJoysoundText(currGlyph.charCode, currGlyph.font);

    // Kerning-only space glyphs (see isSpaceUnicodeChar) were stripped
    // before tokenization, so they don't occupy a tokenizedLyrics position.
    // Treat them as transparent here too, folding their width into
    // whatever's on either side, rather than letting them force a flush
    // mid-word (e.g. 少[space]年, still one word) or drift this walk out of
    // alignment with tokenizedLyrics.
    if (isSpaceUnicodeChar(unicodeChar)) {
      if (phraseStart !== null) {
        currPhraseWidth += currGlyph.width;
      } else {
        currXPos += currGlyph.width;
      }
      continue;
    }

    if (unreadTokens.has(tokenizedLyricsIndex)) {
      // Sentinel marking this glyph as resolved via dictionary/kuroshiro
      // lookup rather than a real furigana index (see the 6969 marker note
      // in getTokenIndexByXPos).
      currGlyph.furiganaIndex = 6969;
      phraseStart ??= tokenizedLyricsIndex;
      currPhraseWidth += currGlyph.width;
    } else {
      if (phraseStart !== null) {
        fillerRomajiBlocks.push({
          phrase: kanjiTokensToRomaji(
            tokenizedLyrics,
            phraseStart,
            tokenizedLyricsIndex,
          ),
          xPos: currXPos,
          sourceWidth: currPhraseWidth,
        });

        currXPos += currPhraseWidth;
        phraseStart = null;
        currPhraseWidth = 0;
      }
      currXPos += currGlyph.width;
    }

    [tokenizedLyricsIndex, tokenizedLyricsCharIndex] = advanceTokenPosition(
      tokenizedLyrics,
      tokenizedLyricsIndex,
      tokenizedLyricsCharIndex,
    );
  }

  if (phraseStart !== null) {
    fillerRomajiBlocks.push({
      phrase: kanjiTokensToRomaji(
        tokenizedLyrics,
        phraseStart,
        tokenizedLyricsIndex,
      ),
      xPos: currXPos,
      sourceWidth: currPhraseWidth,
    });
  }

  return fillerRomajiBlocks;
}

function getFillerRomajiBlocks(
  chars: JoysoundLyricsChar[],
  furigana: JoysoundLyricsFurigana[],
  okuriganaLyrics: string,
): JoysoundLyricsRomaji[] {
  const fillerRomajiBlocks = [];

  // The reading of a kanji can end in っ (決して, 三つ).
  const toRomaji = (hiragana: string, nextIndex: number) =>
    kanaReadingToRomaji(hiragana) +
    (hiragana.endsWith("っ")
      ? getSokuonConsonant(chars, furigana, nextIndex)
      : "");

  let currXPos = 0;

  let hiraganaPhrase = "";
  let kanjiPhrase = "";
  let kanjiPhraseWidth = 0;

  let charIndex = 0;

  for (let i = 0; i < chars.length; i++) {
    const char = chars[i];
    const unicodeChar = decodeJoysoundText(char.charCode, char.font);

    if (
      !isKanjiUnicodeChar(unicodeChar) ||
      char.font !== 0 ||
      char.furiganaIndex >= 0
    ) {
      if (hiraganaPhrase.length > 0) {
        fillerRomajiBlocks.push({
          phrase: toRomaji(hiraganaPhrase, i),
          xPos: currXPos,
          sourceWidth: kanjiPhraseWidth,
        });
      }

      currXPos += kanjiPhraseWidth + char.width;

      hiraganaPhrase = "";
      kanjiPhrase = "";
      kanjiPhraseWidth = 0;

      charIndex += 1;

      if (
        charIndex < okuriganaLyrics.length &&
        okuriganaLyrics[charIndex] === "¬"
      ) {
        charIndex += 1;

        while (
          charIndex < okuriganaLyrics.length &&
          okuriganaLyrics[charIndex] !== "¬"
        ) {
          charIndex += 1;
        }

        charIndex += 1;
      }

      continue;
    }

    kanjiPhrase += unicodeChar;
    kanjiPhraseWidth += char.width;

    charIndex += 1;

    while (
      charIndex < okuriganaLyrics.length &&
      okuriganaLyrics[charIndex] !== "¬"
    ) {
      kanjiPhrase += okuriganaLyrics[charIndex];

      charIndex += 1;
      i += 1;

      kanjiPhraseWidth += chars[i].width;
      chars[i].furiganaIndex = -1;
    }

    charIndex += 1;

    while (
      charIndex < okuriganaLyrics.length &&
      okuriganaLyrics[charIndex] !== "¬"
    ) {
      hiraganaPhrase += okuriganaLyrics[charIndex];
      charIndex += 1;
    }

    charIndex += 1;

    // Kuroshiro can't split a word with 々 (生々しい), so it reads the
    // okurigana along with the kanji. The main row already has the okurigana.
    const okurigana = /[ぁ-ゖ]*$/.exec(kanjiPhrase)![0];

    if (okurigana.length > 0 && hiraganaPhrase.endsWith(okurigana)) {
      const okuriganaWidth = chars
        .slice(i + 1 - okurigana.length, i + 1)
        .reduce((acc, curr) => acc + curr.width, 0);

      fillerRomajiBlocks.push({
        phrase: toRomaji(
          hiraganaPhrase.slice(0, -okurigana.length),
          i + 1 - okurigana.length,
        ),
        xPos: currXPos,
        sourceWidth: kanjiPhraseWidth - okuriganaWidth,
      });

      currXPos += kanjiPhraseWidth;
      hiraganaPhrase = "";
      kanjiPhrase = "";
      kanjiPhraseWidth = 0;
    }
  }

  if (hiraganaPhrase.length > 0) {
    fillerRomajiBlocks.push({
      phrase: toRomaji(hiraganaPhrase, chars.length),
      xPos: currXPos,
      sourceWidth: kanjiPhraseWidth,
    });
  }

  return fillerRomajiBlocks;
}

function mapCharsToFurigana(
  chars: JoysoundLyricsChar[],
  furiganaList: JoysoundLyricsFurigana[],
): void {
  let currXPos = 0;

  for (const char of chars) {
    // A furigana annotation must cover at least 8 pixels of a character to
    // count as mapping to it.
    let bestIntersection = 8;
    const unicodeChar = decodeJoysoundText(char.charCode, char.font);

    for (let i = 0; i < furiganaList.length; i++) {
      const furigana = furiganaList[i];
      const intersection = intervalIntersection(
        currXPos,
        currXPos + char.width,
        furigana.xPos,
        furigana.xPos +
          furigana.chars.length * (RUBY_FONT_SIZE + RUBY_FONT_STROKE * 2),
      );

      if (intersection > bestIntersection) {
        char.furiganaIndex = i;
        bestIntersection = intersection;
      }
    }

    currXPos += char.width;
  }
}

function deleteOverwrittenFuriganaRomaji(
  chars: JoysoundLyricsChar[],
  furiganaRomaji: JoysoundLyricsRomaji[],
): void {
  for (let i = furiganaRomaji.length - 1; i >= 0; i--) {
    let isFuriganaOverwritten = true;

    for (const char of chars) {
      if (char.furiganaIndex === i) {
        isFuriganaOverwritten = false;
        break;
      }
    }

    if (isFuriganaOverwritten) {
      furiganaRomaji.splice(i, 1);
    }
  }
}

async function parseLyricsBlock(
  view: DataView,
  offset: number,
  palette: JoysoundPaletteColor[],
  kuroshiro: KuroshiroSingleton,
  wordSegmentation: boolean,
  skipRomaji: boolean,
) {
  let currOffset = offset;

  const blockSize = view.getUint16(currOffset, true);

  const flags = view.getUint16(currOffset + 2, true);
  const xPos = view.getUint16(currOffset + 4, true);
  const yPos = view.getUint16(currOffset + 6, true);
  const preFill = palette[view.getUint8(currOffset + 8)];
  const postFill = palette[view.getUint8(currOffset + 9)];
  const preBorder = palette[view.getUint8(currOffset + 10)];
  const postBorder = palette[view.getUint8(currOffset + 11)];

  const chars = [];
  const charCount = view.getUint16(currOffset + 12, true);

  currOffset += 14;

  for (let i = 0; i < charCount; i++) {
    const charFont = view.getUint8(currOffset);
    const charCode = view.getUint16(currOffset + 1, true);
    const charWidth = view.getUint16(currOffset + 3, true);

    chars.push({
      font: charFont,
      width: charWidth,
      charCode,
      furiganaIndex: -1,
    });

    currOffset += 5;
  }

  const furigana = [];
  const furiganaCount = view.getUint16(currOffset, true);

  currOffset += 2;

  for (let i = 0; i < furiganaCount; i++) {
    const furiganaChars = [];

    const furiganaLength = view.getUint16(currOffset, true);
    const furiganaXPos = view.getUint16(currOffset + 2, true);

    for (let j = 0; j < furiganaLength; j++) {
      furiganaChars.push(view.getUint16(currOffset + 4 + j * 2, true));
    }

    furigana.push({
      length: furiganaLength,
      xPos: furiganaXPos,
      chars: furiganaChars,
    });

    currOffset += 4 + furiganaLength * 2;
  }

  // The next block starts blockSize further on, so zero would never advance.
  invariant(blockSize >= LYRICS_BLOCK_HEADER_SIZE, "Bad lyrics block size");

  let romaji: JoysoundLyricsRomaji[] = [];

  if (!skipRomaji) {
    mapCharsToFurigana(chars, furigana);

    await kuroshiro.analyzerInitPromise;

    // Kuromoji only knows full-width digits.
    const rawLyrics = getRawLyrics(chars).replace(/[0-9]/g, toFullWidth);
    const tokenizedLyrics = await kuroshiro.analyzer.parse(
      rawLyrics.replace(/[ 　]/g, ""),
    );
    fixNanReadings(tokenizedLyrics);
    fixSungReadings(tokenizedLyrics);
    fixIterationMarkReadings(tokenizedLyrics);
    joinCountedWords(tokenizedLyrics);
    const convertedLyrics = await getOkuriganaLyrics(
      kuroshiro.kuroshiro,
      rawLyrics,
      tokenizedLyrics,
    );
    // Kuromoji takes the 愛し of 愛してる for 愛しい (いとしい) after a word like
    // ごめん or ねえ, and the first 来る of 来る日も来る日も for きたる. It also
    // reads 彷徨い as うろつい, and この間 as このかん.
    const okuriganaLyrics = convertedLyrics
      .replace(/愛¬いと¬し(?=て)/g, "愛¬あい¬し")
      .replace(/来¬きた¬る/g, "来¬く¬る")
      .replace(/彷徨¬うろつ¬/g, "彷徨¬さまよ¬")
      .replace(/(?<=[こそ]の)間¬かん¬/g, "間¬あいだ¬");

    const unreadTokens = getUnreadTokens(chars, tokenizedLyrics);
    const mainRomaji = getMainRomajiBlocks(
      chars,
      furigana,
      tokenizedLyrics,
      unreadTokens,
      wordSegmentation,
    );
    const furiganaRomaji = getFuriganaRomajiBlocks(chars, furigana);
    // For kanji without furigana and no kana (i.e. 空), dictionary.json takes
    // priority, falling back to kuroshiro.
    const nonKanaRomaji = getNonKanaRomajiBlocks(
      chars,
      tokenizedLyrics,
      unreadTokens,
    );
    // For kanji without furigana but with kana (i.e. 下げる), kuroshiro's
    // okurigana format resolves the reading.
    const fillerRomaji = getFillerRomajiBlocks(
      chars,
      furigana,
      okuriganaLyrics,
    );

    deleteOverwrittenFuriganaRomaji(chars, furiganaRomaji);

    const combinedRomaji = mainRomaji
      .concat(furiganaRomaji)
      .concat(nonKanaRomaji)
      .concat(fillerRomaji);

    resolvePendingSokuon(combinedRomaji);

    romaji = wordSegmentation
      ? mergeRomajiByWord(
          combinedRomaji,
          getTokenIndexByXPos(chars, furigana, tokenizedLyrics),
        )
      : combinedRomaji;
  }

  return {
    blockSize,
    flags,
    xPos,
    yPos,
    preFill,
    postFill,
    preBorder,
    postBorder,
    chars,
    furigana,
    romaji,
    scrollEvents: [],
    fadeinTime: -1,
    fadeoutTime: -1,
  };
}

function readSJISString(view: DataView, offset: number, size: number): string {
  let unicodeString = "";
  let currOffset = offset;

  while (currOffset < offset + size) {
    if (view.getUint8(currOffset) === 0) {
      break;
    }

    let charCode;
    const firstByte = view.getUint8(currOffset);

    if (firstByte <= 0x7f || (firstByte > 0xa0 && firstByte <= 0xdf)) {
      charCode = view.getUint8(currOffset);

      unicodeString += decodeJoysoundText(charCode);
      currOffset += 1;

      continue;
    }

    charCode = view.getUint16(currOffset);
    unicodeString += decodeJoysoundText(charCode);

    currOffset += 2;
  }

  return unicodeString;
}

function parseJoy02Metadata(
  data: ArrayBuffer,
  offset: number,
  size: number,
): JoysoundMetadata {
  const metadataView = new DataView(data, offset, size);

  const currOffset = 0;

  const musicNameOffset = metadataView.getUint16(currOffset + 2, true);
  const artistNameOffset = metadataView.getUint16(currOffset + 4, true);
  const lyricistNameOffset = metadataView.getUint16(currOffset + 6, true);
  const composerNameOffset = metadataView.getUint16(currOffset + 8, true);
  const musicNameReadingOffset = metadataView.getUint16(currOffset + 10, true);
  const artistNameReadingOffset = metadataView.getUint16(currOffset + 12, true);
  const jasracCodeOffset = metadataView.getUint16(currOffset + 14, true);

  const musicName = readSJISString(
    metadataView,
    musicNameOffset,
    artistNameOffset - musicNameOffset,
  );
  const artistName = readSJISString(
    metadataView,
    artistNameOffset,
    lyricistNameOffset - artistNameOffset,
  );
  const lyricistName = readSJISString(
    metadataView,
    lyricistNameOffset,
    composerNameOffset - lyricistNameOffset,
  );
  const composerName = readSJISString(
    metadataView,
    composerNameOffset,
    musicNameReadingOffset - composerNameOffset,
  );
  const musicNameReading = readSJISString(
    metadataView,
    musicNameReadingOffset,
    artistNameReadingOffset - musicNameReadingOffset,
  );
  const artistNameReading = readSJISString(
    metadataView,
    artistNameReadingOffset,
    jasracCodeOffset - artistNameReadingOffset,
  );

  return {
    musicName,
    artistName,
    lyricistName,
    composerName,
    musicNameReading,
    artistNameReading,
    fadeoutTime: 0,
  };
}

function intervalIntersection(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
): number {
  if (bStart > aEnd || aStart > bEnd) {
    return -1;
  }

  const intersectionStart = Math.max(aStart, bStart);
  const intersectionEnd = Math.min(aEnd, bEnd);

  return intersectionEnd - intersectionStart;
}

async function parseJoy02LyricsData(
  data: ArrayBuffer,
  offset: number,
  size: number,
  kuroshiro: KuroshiroSingleton,
  wordSegmentation: boolean,
  skipRomaji: boolean,
): Promise<JoysoundLyricsBlock[]> {
  const lyricsView = new DataView(data, offset, size);
  const lyricsBlocks = [];

  const palette = [];

  let currOffset = 0;

  for (let i = 0; i < 15; i++) {
    const rgbData = lyricsView.getUint16(currOffset, true);
    const color = {
      id: i,
      rgb: [
        Math.floor((((rgbData >> 10) & 31) / 31) * 255),
        Math.floor((((rgbData >> 5) & 31) / 31) * 255),
        Math.floor((((rgbData >> 0) & 31) / 31) * 255),
      ],
    };

    palette.push(color);

    currOffset += 2;
  }

  while (currOffset < size) {
    const block = await parseLyricsBlock(
      lyricsView,
      currOffset,
      palette,
      kuroshiro,
      wordSegmentation,
      skipRomaji,
    );
    lyricsBlocks.push(block);

    currOffset += block.blockSize;
  }

  return lyricsBlocks;
}

function parseJoy02TimingData(data: ArrayBuffer, offset: number, size: number) {
  const timingView = new DataView(data, offset, size);
  const events = [];

  let currOffset = 0;

  while (currOffset < size) {
    const currTime = timingView.getUint32(currOffset, true);

    const payloadSize = timingView.getUint8(currOffset + 4);
    const payloadBytes = [];

    for (let i = 0; i < payloadSize; i++) {
      payloadBytes.push(timingView.getUint8(currOffset + 5 + i));
    }

    currOffset += 5 + payloadSize;

    events.push({
      currTime,
      payload: payloadBytes,
    });
  }

  return events;
}

function processTimeline(
  timeline: JoysoundTimelineEvent[],
  metadata: JoysoundMetadata,
  lyricsData: JoysoundLyricsBlock[],
) {
  const activeLyricsBlocks = [];

  let currLyricsBlockIndex = -1;
  let scrollLyricsBlockIndex = -1;

  for (const currEvent of timeline) {
    const eventCode = currEvent.payload[0];

    if ([0, 1, 12, 13].includes(eventCode)) {
      if (eventCode % 2 === 0) {
        scrollLyricsBlockIndex += 1;

        while (lyricsData[scrollLyricsBlockIndex].flags === 0xff) {
          scrollLyricsBlockIndex += 1;
        }
      }

      const scrollSpeed = currEvent.payload[1] * (eventCode <= 1 ? 10 : 1);
      const scrollLyricsBlock = lyricsData[scrollLyricsBlockIndex];

      scrollLyricsBlock.scrollEvents.push({
        time: currEvent.currTime,
        speed: scrollSpeed,
      });
    } else if (currEvent.payload[0] === 4) {
      metadata.fadeoutTime = currEvent.currTime;
    } else if (currEvent.payload[0] === 5) {
      for (let i = 0; i < currEvent.payload[1]; i++) {
        const fadeoutIndex = activeLyricsBlocks.shift();
        invariant(fadeoutIndex !== undefined);

        lyricsData[fadeoutIndex].fadeoutTime = currEvent.currTime;
      }
    } else if (currEvent.payload[0] === 6) {
      for (let i = 0; i < currEvent.payload[1]; i++) {
        currLyricsBlockIndex += 1;

        lyricsData[currLyricsBlockIndex].fadeinTime = currEvent.currTime;
        activeLyricsBlocks.push(currLyricsBlockIndex);
      }
    }
  }
}

async function parseJoysoundData(
  data: ArrayBuffer,
  kuroshiro: KuroshiroSingleton,
  // Segment kana-run romaji at kuromoji word boundaries (e.g. あるもの ->
  // "aru" + "mono") instead of the default per-mora blocks (e.g. "a" + "ru"
  // + "mo" + "no", visually glued into "arumono" by zero inter-block gap).
  // The cached .joy_02 blob this parses is raw telop data untouched by this
  // flag. Parsing (and this toggle) happens fresh in the renderer process
  // on every draw, so flipping it needs no re-download or cache bust.
  wordSegmentation: boolean = false,
  // Skip romaji derivation entirely (no kuroshiro/kuromoji involvement;
  // lyrics blocks get an empty romaji list, so main text and furigana still
  // render). This is the graceful-degradation fallback for telop blobs whose
  // romaji pipeline crashes. A plain parse beats a frozen canvas.
  skipRomaji: boolean = false,
): Promise<JoysoundTelopData> {
  const lyricsBlocks = [];

  const view = new DataView(data, 6, 3 * 4);

  const metadataOffset = view.getUint32(0 * 4, true);
  const lyricsOffset = view.getUint32(1 * 4, true);
  const timingOffset = view.getUint32(2 * 4, true);

  const metadata = parseJoy02Metadata(
    data,
    metadataOffset,
    lyricsOffset - metadataOffset,
  );
  const lyricsData = await parseJoy02LyricsData(
    data,
    lyricsOffset,
    timingOffset - lyricsOffset,
    kuroshiro,
    wordSegmentation,
    skipRomaji,
  );
  const timeline = parseJoy02TimingData(
    data,
    timingOffset,
    data.byteLength - timingOffset,
  );

  processTimeline(timeline, metadata, lyricsData);

  return {
    metadata,
    lyrics: lyricsData,
    timeline,
  };
}

// The parse, flattened into what the screen actually draws (see
// telopLayout.ts): every glyph and ruby character decoded to text, romaji in
// draw order, palette indices resolved to colors. Both the TV and the
// remocon's lyrics panel draw from this, so it is the one place those
// decisions get made.
export function toTelopLayout(
  data: JoysoundTelopData,
  annotations: TelopAnnotations,
  breaks: TelopBreak[],
): TelopLayout {
  return {
    version: TELOP_LAYOUT_VERSION,
    annotations: { ...annotations },
    title: {
      musicName: data.metadata.musicName,
      artistName: data.metadata.artistName,
      lyricistName: data.metadata.lyricistName,
      composerName: data.metadata.composerName,
      fadeoutTime: data.metadata.fadeoutTime,
    },
    blocks: data.lyrics.map((block): TelopBlock => ({
      xPos: block.xPos,
      yPos: block.yPos,
      preFill: block.preFill.rgb,
      postFill: block.postFill.rgb,
      preBorder: block.preBorder.rgb,
      postBorder: block.postBorder.rgb,
      glyphs: block.chars.map((char) => ({
        text: decodeJoysoundText(char.charCode, char.font, block.flags),
        width: char.width,
        font: char.font,
      })),
      furigana: block.furigana.map((furigana) => ({
        xPos: furigana.xPos,
        chars: furigana.chars.map((charCode) => decodeJoysoundText(charCode)),
      })),
      // The renderer used to sort these in place at draw time. A stable
      // sort with the same comparator over the same array gives the same
      // order, so drawing happens left to right exactly as before.
      romaji: [...block.romaji]
        .sort((a, b) => a.xPos - b.xPos)
        .map((romaji) => ({ ...romaji })),
      scrollEvents: block.scrollEvents.map((event) => ({ ...event })),
      fadeinTime: block.fadeinTime,
      fadeoutTime: block.fadeoutTime,
    })),
    breaks: breaks.map((b) => ({
      startTime: b.startTime,
      endTime: b.endTime,
      approxDurationSecs: b.approxDurationSecs,
    })),
  };
}

// Joysound's raw API (getFME) returns telop/ogg fields as base64 with the
// first 30 bytes rotated to the end, presumably as a trivial anti-scraping
// obfuscation. Un-rotate before decoding.
export function decodeJoysoundBase64Field(base64: string): Buffer {
  return Buffer.from(base64.slice(30) + base64.slice(0, 30), "base64");
}

export function getSongDuration(data: ArrayBuffer): number {
  const offsetView = new DataView(data, 6, 4);
  const metadataOffset = offsetView.getUint32(0, true);
  const metadataView = new DataView(data, metadataOffset, 20);

  return metadataView.getUint16(18, true);
}

// Kanji, kana and CJK punctuation, minus the ideographic space (U+3000),
// which is whitespace rather than a character.
const CJK_CHAR_RE =
  /[\u3001-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff66-\uff9d]/;

// Telop blocks pad furigana-bearing kanji with spaces so the reading has room
// above it, so "少年よ" arrives as " 少 年よ". Those are layout, not text, and
// a space between two CJK characters is always one of them: real spaces in a
// mixed-script lyric ("Baby 愛してる") have a Latin character on one side.
function stripFuriganaPadding(text: string): string {
  return text.replace(
    new RegExp(`(${CJK_CHAR_RE.source})\\s+(?=${CJK_CHAR_RE.source})`, "g"),
    "$1",
  );
}

// The plain text of the lyrics, one entry per displayed line, for surfaces
// that want to read the lyrics rather than draw them (the song page preview).
//
// This walks the same blocks parseJoy02LyricsData does, but skips furigana
// mapping, the romaji pipeline, and the timeline, so it needs no kuroshiro and
// stays synchronous (parseJoysoundData is async only because kuroshiro is).
//
// A block is not a line: the telop splits a line into separately positioned
// runs (per word in a Latin lyric, per phrase in a Japanese one) and lays them
// out along a shared yPos, alternating yPos between successive lines so one
// can fade in while the previous is still up. So a line is a run of
// consecutive blocks sharing a yPos, and the gaps between those blocks are
// what separate the words.
export function getJoysoundLyricsLines(data: ArrayBuffer): string[] {
  const offsetView = new DataView(data, 6, 3 * 4);
  const lyricsOffset = offsetView.getUint32(1 * 4, true);
  const timingOffset = offsetView.getUint32(2 * 4, true);

  const size = timingOffset - lyricsOffset;
  const lyricsView = new DataView(data, lyricsOffset, size);

  const lines: string[] = [];

  let currentLineParts: string[] = [];
  let currentLineYPos = -1;

  const flushLine = () => {
    const line = currentLineParts.join(" ").replace(/\s+/g, " ").trim();

    if (line) {
      lines.push(line);
    }

    currentLineParts = [];
  };

  // The 15-entry color palette precedes the blocks.
  let currOffset = 15 * 2;

  while (currOffset < size) {
    const blockSize = lyricsView.getUint16(currOffset, true);

    // A zero-length block would spin forever. Telops in the wild don't have
    // one, but this parses bytes straight off the network.
    if (blockSize < LYRICS_BLOCK_HEADER_SIZE) {
      break;
    }

    const flags = lyricsView.getUint16(currOffset + 2, true);
    const yPos = lyricsView.getUint16(currOffset + 6, true);
    const charCount = lyricsView.getUint16(currOffset + 12, true);

    let charOffset = currOffset + LYRICS_BLOCK_HEADER_SIZE;
    let blockText = "";

    for (let i = 0; i < charCount; i++) {
      const charFont = lyricsView.getUint8(charOffset);
      const charCode = lyricsView.getUint16(charOffset + 1, true);

      // flags matters: it is what tells the card-suit glyphs apart from the
      // Shift-JIS characters sharing their code points.
      blockText += decodeJoysoundText(charCode, charFont, flags);

      charOffset += 5;
    }

    if (yPos !== currentLineYPos) {
      flushLine();
      currentLineYPos = yPos;
    }

    currentLineParts.push(stripFuriganaPadding(blockText.trim()));

    currOffset += blockSize;
  }

  flushLine();

  return lines;
}

export default parseJoysoundData;
