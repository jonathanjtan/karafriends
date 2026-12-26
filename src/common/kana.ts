// Half-width kana and full-width letters the way everything else writes them:
// ｱｲﾄﾞﾙ as アイドル, ＡＢＣ as ABC. NFKC for the whole text would also take
// symbols such as ゛ and … apart.
export function toPlainWidth(text: string): string {
  return text
    .replace(/[\uff00-\uffef]+/g, (run) => run.normalize("NFKC"))
    .normalize("NFC");
}

// The kana that ゝ and ゞ stand for, given the one before.
export function expandIterationMark(mark: string, previous: string): string {
  const base = previous.normalize("NFD").charAt(0);

  if (mark === "ゝ" || mark === "ヽ") {
    return base;
  }

  const voiced = `${base}\u3099`.normalize("NFC");

  return voiced.length === 1 ? voiced : base;
}

// The consonant of a kana in front of the small ones that replace its vowel,
// which WanaKana writes out: フォ as fuo, ティ as tei.
const LOANWORD_CONSONANTS: Record<string, [string, string]> = {
  ヴ: ["v", "ァィェォュ"],
  フ: ["f", "ァィェォュ"],
  ツ: ["ts", "ァィェォ"],
  テ: ["t", "ィュ"],
  デ: ["d", "ィュ"],
  ト: ["t", "ゥ"],
  ド: ["d", "ゥ"],
  ウ: ["w", "ィェォ"],
  イ: ["y", "ェ"],
  ク: ["kw", "ァィェォ"],
  グ: ["gw", "ァィェォ"],
  ス: ["s", "ィ"],
  ズ: ["z", "ィ"],
};

const SMALL_KANA_ROMAJI: Record<string, string> = {
  ァ: "a",
  ィ: "i",
  ゥ: "u",
  ェ: "e",
  ォ: "o",
  ュ: "yu",
};

// A name's reading for WanaKana to turn into romaji: in katakana, the only kana
// it writes ー as a long vowel in, with the sounds that it can't write already
// spelled out.
export function toRomanizableReading(reading: string): string {
  return toPlainWidth(reading)
    .replace(
      /([ぁ-ゖァ-ヺ])([ゝゞヽヾ])/g,
      (_, previous: string, mark: string) =>
        previous + expandIterationMark(mark, previous),
    )
    .replace(/[ぁ-ゖ]/g, (kana) =>
      String.fromCharCode(kana.charCodeAt(0) + 0x60),
    )
    .replace(/[ヵヶ]/g, "カ")
    .replace(/・/g, " ")
    .replace(
      /(ッ?)([ヴフツテデトドウイクグスズ])([ァィゥェォュ])(ー*)/g,
      (match, sokuon: string, base: string, small: string, long: string) => {
        const [consonant, vowels] = LOANWORD_CONSONANTS[base];
        const vowel = SMALL_KANA_ROMAJI[small];

        return vowels.includes(small)
          ? (sokuon && consonant.charAt(0)) +
              consonant +
              vowel +
              vowel.slice(-1).repeat(long.length)
          : match;
      },
    );
}
