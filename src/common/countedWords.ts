const KANJI_DIGITS = "〇一二三四五六七八九";

const NUMERAL_READINGS: Record<string, string> = {
  〇: "ゼロ",
  一: "イチ",
  二: "ニ",
  三: "サン",
  四: "ヨン",
  五: "ゴ",
  六: "ロク",
  七: "ナナ",
  八: "ハチ",
  九: "キュウ",
  十: "ジュウ",
  百: "ヒャク",
  千: "セン",
  万: "マン",
  億: "オク",
  何: "ナン",
};

const IRREGULAR_NUMERALS: Record<string, string> = {
  一千: "イッセン",
  三千: "サンゼン",
  八千: "ハッセン",
  何千: "ナンゼン",
  三百: "サンビャク",
  六百: "ロッピャク",
  八百: "ハッピャク",
  何百: "ナンビャク",
};

const DAYS: Record<string, string> = {
  二: "フツカ",
  三: "ミッカ",
  四: "ヨッカ",
  五: "イツカ",
  六: "ムイカ",
  七: "ナノカ",
  八: "ヨウカ",
  九: "ココノカ",
  十: "トオカ",
  十四: "ジュウヨッカ",
  二十: "ハツカ",
  二十四: "ニジュウヨッカ",
};

// The numerals that a counter reads another way: 四時 is よじ, 四月 is しがつ.
const NUMERALS_BEFORE_COUNTER: Record<string, Record<string, string>> = {
  人: { 四: "ヨ" },
  年: { 四: "ヨ" },
  円: { 四: "ヨ" },
  時: { 〇: "レイ", 四: "ヨ", 七: "シチ", 九: "ク" },
  月: { 四: "シ", 七: "シチ", 九: "ク" },
  点: { 〇: "レイ" },
};

const COUNTERS: Record<string, string> = {
  人: "ニン",
  年: "ネン",
  円: "エン",
  時: "ジ",
  月: "ガツ",
  日: "ニチ",
  歳: "サイ",
  才: "サイ",
  回: "カイ",
  階: "カイ",
  個: "コ",
  曲: "キョク",
  ヶ月: "カゲツ",
  ヵ月: "カゲツ",
  ケ月: "カゲツ",
  カ月: "カゲツ",
  か月: "カゲツ",
  週: "シュウ",
  周: "シュウ",
  世紀: "セイキ",
  章: "ショウ",
  冊: "サツ",
  点: "テン",
  通: "ツウ",
  着: "チャク",
  度: "ド",
  番: "バン",
  枚: "マイ",
  秒: "ビョウ",
  代: "ダイ",
  倍: "バイ",
  名: "メイ",
  話: "ワ",
  本: "ホン",
  匹: "ヒキ",
  杯: "ハイ",
  分: "フン",
  歩: "ホ",
  発: "ハツ",
};

// The numeral in kanji without positional zeros, ３６５ as 三百六十五.
function toKanjiNumeral(digits: string): string | null {
  if (digits.length > 4 || (digits.length > 1 && digits.startsWith("〇"))) {
    return null;
  }

  return digits.length === 1
    ? digits
    : [...digits]
        .map((digit, i) => {
          const unit = ["千", "百", "十", ""][4 - digits.length + i];

          return digit === "〇"
            ? ""
            : (digit === "一" && unit !== "" ? "" : digit) + unit;
        })
        .join("");
}

function normalizeNumeral(text: string): string | null {
  const digits = text.replace(/[０-９]/g, (digit) =>
    KANJI_DIGITS.charAt(digit.charCodeAt(0) - "０".charCodeAt(0)),
  );
  // 二三 is "two or three", not 23.
  const isPositional = digits !== text || digits.includes("〇");
  let isValid = true;

  const numeral = digits.replace(/[〇一二三四五六七八九]+/g, (run) => {
    const kanji = isPositional || run.length === 1 ? toKanjiNumeral(run) : null;
    isValid &&= kanji !== null;
    return kanji ?? "";
  });

  return isValid && /^[〇一二三四五六七八九十百千万億何]+$/.test(numeral)
    ? numeral
    : null;
}

function readNumeral(numeral: string): string {
  return numeral.replace(
    /[一三八何]千|[三六八何]百|./g,
    (part) => IRREGULAR_NUMERALS[part] ?? NUMERAL_READINGS[part],
  );
}

/** The katakana reading of a number such as １００万, or null for no number. */
export function readNumber(text: string): string | null {
  const numeral = normalizeNumeral(text);

  return numeral && readNumeral(numeral);
}

/**
 * The katakana reading of a number and the word it counts. `word` can go on
 * after the counter (週間, 人組), with `wordReading` the reading of all of it.
 * Returns null for what it doesn't know.
 */
export function readCountedWord(
  count: string,
  word: string,
  wordReading: string,
): string | null {
  const numeral = normalizeNumeral(count);
  const counter = [word.slice(0, 2), word.slice(0, 1)].find(
    (start) => start in COUNTERS,
  );

  if (
    !numeral ||
    counter === undefined ||
    !wordReading.startsWith(COUNTERS[counter])
  ) {
    return null;
  }

  const reading = COUNTERS[counter];
  const rest = wordReading.slice(reading.length);

  if (counter === "日" && numeral in DAYS) {
    return DAYS[numeral] + rest;
  }
  // 一人前 is いちにんまえ.
  if (counter === "人" && /^[一二]$/.test(numeral) && !/^マエ/.test(rest)) {
    return (numeral === "一" ? "ヒトリ" : "フタリ") + rest;
  }
  if (/[歳才]/.test(counter) && numeral === "二十") {
    return "ハタチ" + rest;
  }

  const last = numeral.slice(-1);
  const irregular = NUMERALS_BEFORE_COUNTER[counter]?.[last];

  if (irregular) {
    return readNumeral(numeral.slice(0, -1)) + irregular + reading + rest;
  }

  const numeralReading = readNumeral(numeral);
  const isH = /^[ハヒフホ]/.test(reading);
  const doubles = isH || /^[カキコ]/.test(reading) ? "一六八十百" : "一八十";

  if (/^[ハヒフホカキコサシセテツチ]/.test(reading) && doubles.includes(last)) {
    return (
      numeralReading.slice(0, -1) +
      "ッ" +
      (isH ? toPSound(reading) : reading) +
      rest
    );
  }

  // さんぼん but さんぷん, and よんほん but よんぷん.
  if (isH && /[分歩発]/.test(counter) && /[三四千万何]/.test(last)) {
    return numeralReading + toPSound(reading) + rest;
  }
  if (isH && /[三千万何]/.test(last)) {
    return numeralReading + toVoiced(reading) + rest;
  }

  return numeralReading + reading + rest;
}

function toVoiced(reading: string): string {
  return `${reading.charAt(0)}\u3099${reading.slice(1)}`.normalize("NFC");
}

function toPSound(reading: string): string {
  return `${reading.charAt(0)}\u309a${reading.slice(1)}`.normalize("NFC");
}
