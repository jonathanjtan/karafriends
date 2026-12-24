// Titles routinely use full-width commas/spaces as separators (a common
// convention for repeated-word JP titles) where a typed query would use
// plain ASCII ones, so normalize punctuation/whitespace before comparing -
// otherwise an otherwise-exact match never registers as tier 0. The same goes
// for the other full-width forms (！ ？ （ ） Ａ １), which NFKC folds.
export function normalizeForTitleMatch(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[,、]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Titles containing any of these are essentially never the official/full
// music video we want as a background video, even when duration happens to
// line up.
const EXCLUDED_TITLE_KEYWORDS = [
  "cover",
  "reaction",
  "instrumental",
  "off vocal",
  "karaoke",
  "nightcore",
  "8d audio",
  "slowed",
  "midi",
  "dance practice",
  "lyrics",
  "lyric",
  "vietsub",
  "engsub",
  // Japanese-language equivalents. A huge fraction of covers/karaoke/lyric
  // videos for JP songs are titled in Japanese, not English.
  "カラオケ", // karaoke
  "カバー", // cover
  "歌ってみた", // "tried singing it" - amateur cover
  "弾いてみた", // "tried playing it" - amateur instrumental cover
  "弾き語り", // solo acoustic cover
  "リアクション", // reaction
  "オルゴール", // music box arrangement
  "歌詞付き", // "with lyrics" - lyrics video
  "歌詞動画", // lyrics video
  "歌詞あり", // "has lyrics" - lyrics video
  // JP songs are also heavily reposted with Korean fan subtitles/translations.
  "가사", // lyrics
  "번역", // translation
  "자막", // subtitles
  "커버", // cover
  "ซับไทย", // Thai subtitles
];

// "live" needs a word-boundary check rather than a plain substring match -
// unlike the other keywords above, it collides with ordinary words that can
// legitimately appear in a title ("alive", "delivery", "olive"). Its Japanese
// spelling is the tail end of ドライブ (drive). And Love Live! (ラブライブ！) is a
// franchise with hundreds of songs in both catalogs.
const EXCLUDED_TITLE_WORD_PATTERNS = [
  /(?<!\blove )\blive\b/,
  /\bsped[\s-]*up\b/,
  /(?<!ド|ラブ)ライブ/,
  // World live and band live, which only look like they contain ドライブ.
  /(?:ワール|バン)ドライブ/,
];

function hasExcludedWord(normalizedTitle: string): boolean {
  return (
    EXCLUDED_TITLE_KEYWORDS.some((keyword) =>
      normalizedTitle.includes(keyword),
    ) ||
    EXCLUDED_TITLE_WORD_PATTERNS.some((pattern) =>
      pattern.test(normalizedTitle),
    )
  );
}

// A song can have one of the excluded words in its own name ("Undercover",
// "Live Forever"), which every upload of it then carries, the right one
// included. For those songs the name is taken out before looking. Only for
// those: cutting a name like "E" out of every title would break up the words
// being looked for. And only once, so "Live (Live at Budokan)" is still caught.
export function isExcludedMusicVideoTitle(
  title: string,
  songName: string,
): boolean {
  const normalizedTitle = normalizeForTitleMatch(title);
  const normalizedSongName = normalizeForTitleMatch(songName);
  return hasExcludedWord(
    hasExcludedWord(normalizedSongName)
      ? normalizedTitle.replace(normalizedSongName, " ")
      : normalizedTitle,
  );
}
