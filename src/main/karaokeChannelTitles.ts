// How each karaoke channel's video titles read as a song and an artist, and
// whether a parsed title answers a search. karaokeChannels.ts does the
// searching; this file imports nothing so the unit tests can load it.

// Lower rank wins when the same song shows up as several renders on one
// channel. 0 is "the render you actually want to sing to".
const RANK_PREFERRED = 0;
const RANK_STANDARD = 1;
const RANK_ALTERNATE = 2;
const RANK_NOVELTY = 3;

export interface ParsedKaraokeTitle {
  readonly name: string;
  readonly artistName: string;
  // Short tag shown on the row ("no guide", "female key"). Null for a
  // channel's plain, unmarked render, where there is nothing to say about it.
  readonly variant: string | null;
  // The channel's own catalog number where it publishes one in the title
  // (KY.NNNNN). Display only; nothing keys off it.
  readonly catalogId: string | null;
  readonly rank: number;
}

function tidy(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

// Sing King: "Artist - Song (Karaoke Version)". The paren group is anchored to
// the end so a song whose own name carries brackets ("Song (feat. X)") keeps
// them instead of having the lazy match stop early.
const SING_KING_RE = /^(.+?)\s+-\s+(.+?)\s*\(([^()]*)\)\s*$/;

export function parseSingKing(title: string): ParsedKaraokeTitle | null {
  const match = title.match(SING_KING_RE);
  if (!match) return null;

  const [, artistName, name, tag] = match;
  if (!/karaoke|backing track/i.test(tag)) return null;

  let variant: string | null = null;
  let rank = RANK_NOVELTY;
  if (/karaoke version/i.test(tag)) {
    rank = RANK_PREFERRED;
  } else if (/backing track/i.test(tag)) {
    variant = "backing track";
    rank = RANK_ALTERNATE;
  } else if (/piano/i.test(tag)) {
    variant = "piano";
  } else if (/acoustic/i.test(tag)) {
    variant = "acoustic";
  } else {
    variant = tidy(tag).toLowerCase();
  }

  return {
    name: tidy(name),
    artistName: tidy(artistName),
    variant,
    catalogId: null,
    rank,
  };
}

// カラオケ歌っちゃ王's romaji sibling: "Song – Artist (Romaji Karaoke no
// guide)". The separator is an en dash, not a hyphen.
const UTACCHAO_ROMAJI_RE =
  /^(.+?)\s+[–—-]\s+(.+?)\s*\(Romaji Karaoke\s+(with guide|no guide)\)\s*$/i;

export function parseUtacchaoRomaji(title: string): ParsedKaraokeTitle | null {
  const match = title.match(UTACCHAO_ROMAJI_RE);
  if (!match) return null;

  const [, name, artistName, guide] = match;
  const noGuide = /no guide/i.test(guide);

  return {
    name: tidy(name),
    artistName: tidy(artistName),
    variant: noGuide ? "no guide" : "guide melody",
    catalogId: null,
    rank: noGuide ? RANK_PREFERRED : RANK_STANDARD,
  };
}

// カラオケ歌っちゃ王 proper: "【カラオケ】Song / Artist" with the guide, and
// "【ガイドなし】Song/Artist【カラオケ】" without it. Some uploads append a
// tie-up after a pipe ("... | 葬送のフリーレンOP"), and the binaural
// 【立体音響カラオケ】 re-renders are a different mix entirely, not a
// karaoke take anyone queues on purpose, so they're dropped.
const UTACCHAOH_RE = /^【([^】]+)】\s*(.+?)\s*(?:【[^】]*】\s*)?$/;

export function parseUtacchaoh(title: string): ParsedKaraokeTitle | null {
  const match = title.match(UTACCHAOH_RE);
  if (!match) return null;

  const [, tag, rest] = match;
  if (/立体音響|生音|アニメ映像/.test(tag)) return null;

  const noGuide = /ガイドなし/.test(tag);
  if (!noGuide && !/カラオケ/.test(tag)) return null;

  const body = rest.split("|")[0];
  // Song names contain slashes far more often than artist names do, so split
  // on the last one. A spaced slash is the surer separator where there is one,
  // and a doubled slash is never one: it is part of a name (DISH//).
  const split =
    body.match(/^(.*\S)\s+\/\s+(\S.*)$/) ?? body.match(/^(.*[^/])\/([^/].*)$/);
  if (!split) return null;

  const [, name, artistName] = split;

  return {
    name: tidy(name),
    artistName: tidy(artistName),
    variant: noGuide ? "no guide" : "guide melody",
    catalogId: null,
    rank: noGuide ? RANK_PREFERRED : RANK_STANDARD,
  };
}

// EdKara: "練習用カラオケ♬ Song - Artist 【ガイドメロディ付】…" and
// "Karaoke♬ Song - Artist 【No Guide Melody】…" (the no-guide half is titled
// in romaji, the with-guide half in Japanese, which is why the two are hard
// to pair by title, and why edkara.jp's own song pages are the reliable way
// to find both). A leading 【原曲キー±8】 marks the hour-long every-key
// compilation; the duration filter would catch it anyway, but naming it here
// keeps the reason visible.
const EDKARA_RE =
  /^(?:練習用カラオケ|カラオケ|Karaoke)♬\s*(【[^】]*】)?\s*(.+?)\s+-\s+(.+?)\s*【([^】]+)】/;

export function parseEdkara(title: string): ParsedKaraokeTitle | null {
  const match = title.match(EDKARA_RE);
  if (!match) return null;

  const [, keyTag, name, artistName, guideTag] = match;
  if (keyTag) return null;

  const noGuide = /No Guide Melody|ガイドメロディなし/i.test(guideTag);
  const withGuide = /ガイドメロディ付/.test(guideTag);
  if (!noGuide && !withGuide) return null;

  return {
    name: tidy(name),
    artistName: tidy(artistName),
    variant: noGuide ? "no guide" : "guide melody",
    catalogId: null,
    rank: noGuide ? RANK_PREFERRED : RANK_STANDARD,
  };
}

// TJ: "[TJ노래방] Song - Artist / TJ Karaoke", with an optional key shift in
// the bracket ("[TJ노래방 / 1키내림]"). TJ's 곡번호 lives in the description
// rather than the title, and fetching a description per row would cost one
// extra request per result, so these rows carry no catalog id.
const TJ_RE =
  /^\[TJ노래방\s*(?:\/\s*([^\]]+?))?\]\s*(.+?)\s+-\s+(.+?)\s*\/\s*TJ\s*Karaoke/i;

export function parseTj(title: string): ParsedKaraokeTitle | null {
  const match = title.match(TJ_RE);
  if (!match) return null;

  const [, keyTag, name, artistName] = match;

  return {
    name: tidy(name),
    artistName: tidy(artistName),
    variant: keyTag ? tidy(keyTag) : null,
    catalogId: null,
    rank: keyTag ? RANK_ALTERNATE : RANK_PREFERRED,
  };
}

// KY: "Song - Artist (KY.71735) / KY Karaoke", optionally tagged. Unlike TJ,
// the catalog number is right there in the title. KY's plain render carries
// the guide melody, so [멜로디제거] is the one to prefer here.
const KY_RE = /^(?:\[([^\]]+)\]\s*)?(.+?)\s+-\s+(.+?)\s*\(KY\.(\d+)\)/;

export function parseKy(title: string): ParsedKaraokeTitle | null {
  const match = title.match(KY_RE);
  if (!match) return null;

  const [, tag, name, artistName, catalogId] = match;

  let variant: string | null = null;
  let rank = RANK_STANDARD;
  if (tag && /멜로디제거/.test(tag)) {
    variant = "melody removed";
    rank = RANK_PREFERRED;
  } else if (tag && /악보영상/.test(tag)) {
    // A scrolling sheet-music video, not a backing track.
    return null;
  } else if (tag && /코러스/.test(tag)) {
    variant = "chorus";
    rank = RANK_ALTERNATE;
  } else if (tag && /남자키/.test(tag)) {
    variant = "male key";
    rank = RANK_NOVELTY;
  } else if (tag && /여자키/.test(tag)) {
    variant = "female key";
    rank = RANK_NOVELTY;
  }

  return {
    name: tidy(name),
    artistName: tidy(artistName),
    variant,
    catalogId,
    rank,
  };
}

// CC Karaoke: "Artist • Song (CC Karaoke / Instrumental)", with a bullet and
// artist first. Anything after the (CC…) group is decoration ([UVR], emoji).
const CC_RE = /^(.+?)\s*•\s*(.+?)\s*\(CC\b[^)]*\)/;

export function parseCcKaraoke(title: string): ParsedKaraokeTitle | null {
  const match = title.match(CC_RE);
  if (!match) return null;

  const [, artistName, name] = match;

  return {
    name: tidy(name),
    artistName: tidy(artistName),
    variant: null,
    catalogId: null,
    rank: RANK_PREFERRED,
  };
}

// Funbox: "Artist - Song (Funbox Karaoke, 2006)". The year is the original
// song's, not the upload's, and isn't worth surfacing.
const FUNBOX_RE = /^(.+?)\s+-\s+(.+?)\s*\(Funbox Karaoke,?\s*\d*\)/i;

export function parseFunbox(title: string): ParsedKaraokeTitle | null {
  const match = title.match(FUNBOX_RE);
  if (!match) return null;

  const [, artistName, name] = match;

  return {
    name: tidy(name),
    artistName: tidy(artistName),
    variant: null,
    catalogId: null,
    rank: RANK_PREFERRED,
  };
}

// Lemmy Caution: "Artist -  Song (karaoke)", often with a doubled space.
const LEMMY_RE = /^(.+?)\s+-\s+(.+?)\s*\(karaoke\)\s*$/i;

export function parseLemmyCaution(title: string): ParsedKaraokeTitle | null {
  const match = title.match(LEMMY_RE);
  if (!match) return null;

  const [, artistName, name] = match;

  return {
    name: tidy(name),
    artistName: tidy(artistName),
    variant: null,
    catalogId: null,
    rank: RANK_PREFERRED,
  };
}

// KaraFun: "Song - Artist | Karaoke Version | KaraFun". Song first, and the
// two-pipe suffix is invariant across the whole catalog, so the separator is
// unambiguous even when the artist itself contains " - ". A song's own
// qualifier stays in the name ("Bohemian Rhapsody (Live Aid)"), which is the
// point: KaraFun publishes several distinct arrangements of a standard and
// the qualifier is the only thing telling them apart.
const KARAFUN_RE =
  /^(.+?)\s+-\s+(.+?)\s*\|\s*Karaoke Version\s*\|\s*KaraFun\s*$/i;

export function parseKarafun(title: string): ParsedKaraokeTitle | null {
  const match = title.match(KARAFUN_RE);
  if (!match) return null;

  const [, name, artistName] = match;

  return {
    name: tidy(name),
    artistName: tidy(artistName),
    variant: null,
    catalogId: null,
    rank: RANK_PREFERRED,
  };
}

// Piano Karaoke: "Song (LOWER -3) - Artist - Piano Karaoke Instrumental",
// sometimes without "Instrumental" and sometimes with a trailing note
// ("(chill out version)"), so the tail after the tag is ignored rather than
// anchored. Unlike every other channel here the variant is non-null even for
// the plain render: on a full-band channel "no tag" means "the ordinary
// backing track", but a piano reduction of a rock song is a different thing
// to sing to and the row has to say so.
//
// The hyphen between song and artist is looked for with spaces around it
// first, so one inside a name ("Anti-Hero") doesn't split it. Titles typed
// without the spaces fall through to the second form.
const PIANO_KARAOKE_RE =
  /^(.+?)\s*(?:\((LOWER|HIGHER)\s*[+-]?\s*\d+\))?\s+-\s+(.+?)\s*-\s*Piano\s+Karaoke(?:\s+Instrumental)?\b/i;
const PIANO_KARAOKE_UNSPACED_RE =
  /^(.+?)\s*(?:\((LOWER|HIGHER)\s*[+-]?\s*\d+\)\s*)?-\s*(.+?)\s*-\s*Piano\s+Karaoke(?:\s+Instrumental)?\b/i;

export function parsePianoKaraoke(title: string): ParsedKaraokeTitle | null {
  const match =
    title.match(PIANO_KARAOKE_RE) ?? title.match(PIANO_KARAOKE_UNSPACED_RE);
  if (!match) return null;

  const [, name, keyTag, artistName] = match;

  return {
    name: tidy(name),
    artistName: tidy(artistName),
    variant: keyTag ? `piano, ${keyTag.toLowerCase()} key` : "piano",
    catalogId: null,
    rank: keyTag ? RANK_ALTERNATE : RANK_PREFERRED,
  };
}

// Sing2Piano titles the same render four different ways, and the tag itself
// flips word order between "Piano Karaoke" and "Karaoke Piano", so this one
// is a ladder of forms rather than a single regex. What it refuses to guess
// at is the traditional/carol uploads ("Silent Night (Piano Karaoke)"), which
// carry no artist in the title at all: there is nothing to parse, so they are
// dropped rather than attributed to nobody.
const SING2PIANO_TAG = "(?:Piano Karaoke|Karaoke Piano)(?:\\s+Instrumental)?";
const SING2PIANO_KEY = "\\((Lower|Higher) Key\\)";

// Each form says which capture is the song, the artist, and the key shift, so
// a form that moves the key tag can't silently drop it: Sing2Piano publishes
// as many transposed renders as plain ones, and a lower-key take served as if
// it were the original is the one failure here nobody notices until they are
// already singing.
interface Sing2PianoForm {
  readonly re: RegExp;
  readonly name: number;
  readonly artist: number;
  readonly key: number | null;
}

const SING2PIANO_FORMS: readonly Sing2PianoForm[] = [
  // "Song Karaoke | Artist (Karaoke Piano)"
  {
    re: new RegExp(
      `^(.+?)\\s+Karaoke\\s*\\|\\s*(.+?)\\s*(?:${SING2PIANO_KEY}\\s*)?\\(${SING2PIANO_TAG}\\)\\s*$`,
      "i",
    ),
    name: 1,
    artist: 2,
    key: 3,
  },
  // "Artist - Song (Lower Key) Piano Karaoke", the tag left unparenthesized.
  {
    re: new RegExp(
      `^(.+?)\\s+-\\s+(.+?)\\s*${SING2PIANO_KEY}\\s*${SING2PIANO_TAG}\\s*$`,
      "i",
    ),
    name: 2,
    artist: 1,
    key: 3,
  },
  // "Artist - Song (Piano Karaoke)", with the key shift, where there is one,
  // trailing the tag instead of preceding it, in parentheses or not.
  {
    re: new RegExp(
      `^(.+?)\\s+-\\s+(.+?)\\s*\\(${SING2PIANO_TAG}\\)\\s*(?:\\(?${SING2PIANO_KEY.slice(2, -2)}\\)?)?\\s*$`,
      "i",
    ),
    name: 2,
    artist: 1,
    key: 3,
  },
  // Artist trailing the tag: "Song (Piano Karaoke Instrumental) Whitney
  // Houston". Last, because its shape is loose enough to swallow the others.
  {
    re: new RegExp(`^(.+?)\\s*\\(${SING2PIANO_TAG}\\)\\s*(.+?)\\s*$`, "i"),
    name: 1,
    artist: 2,
    key: null,
  },
];

// A "Demo" is a sample clip, not a backing track anyone can sing a whole song
// over, and it passes the duration filter, so it has to be named here.
const SING2PIANO_DEMO_RE = /\(\s*(?:Piano Karaoke|Karaoke Piano)\s+Demo\s*\)/i;
// Whichever form matched, a lazy capture can still leave the key tag glued to
// the end of the song name, or of an artist that comes last.
const SING2PIANO_TRAILING_KEY_RE = /^(.*?)\s*\(?\b(Lower|Higher) Key\)?\s*$/i;

export function parseSing2Piano(title: string): ParsedKaraokeTitle | null {
  if (SING2PIANO_DEMO_RE.test(title)) return null;

  for (const form of SING2PIANO_FORMS) {
    const match = title.match(form.re);
    if (!match) continue;

    let name = match[form.name];
    let artistName = match[form.artist];
    let key = form.key === null ? null : match[form.key] || null;

    const trailing = name.match(SING2PIANO_TRAILING_KEY_RE);
    if (trailing) {
      name = trailing[1];
      key = key || trailing[2];
    }

    const artistTrailing = artistName.match(SING2PIANO_TRAILING_KEY_RE);
    if (artistTrailing) {
      artistName = artistTrailing[1];
      key = key || artistTrailing[2];
    }
    // The key tag was all there was: a carol again, with no artist to read.
    if (!artistName) return null;

    return {
      name: tidy(name),
      artistName: tidy(artistName),
      variant: key ? `piano, ${key.toLowerCase()} key` : "piano",
      catalogId: null,
      rank: key ? RANK_ALTERNATE : RANK_PREFERRED,
    };
  }

  // What is left carries no artist in the title at all (the traditional and
  // carol uploads, "Silent Night (Piano Karaoke)"). Dropped rather than
  // attributed to nobody.
  return null;
}

// 廣東 KTV: "Karaoke - Song | Artist 【伴奏/伴唱】". The cleanest grammar of
// the Chinese-language channels by some distance, and the pipe means a song
// or artist containing a hyphen can't split the fields wrongly. Some uploads
// carry a romanized prefix before "Karaoke -" and a hashtag tail after the
// bracket, so neither end is anchored.
const GUANGDONG_KTV_RE =
  /(?:^|\s)Karaoke\s*-\s*(.+?)\s*\|\s*(.+?)\s*(?:【[^】]*】|#|$)/i;

export function parseGuangdongKtv(title: string): ParsedKaraokeTitle | null {
  const match = title.match(GUANGDONG_KTV_RE);
  if (!match) return null;

  const artistName = tidy(match[2].replace(/#.*$/, ""));
  if (!artistName) return null;

  return {
    name: tidy(match[1]),
    artistName,
    variant: null,
    catalogId: null,
    rank: RANK_PREFERRED,
  };
}

// Jwee: "Artist 《Song》 Pinyin Karaoke Version Instrumental Music 拼音卡拉OK
// 伴奏 …". The 《》 corner brackets fence the song off unambiguously. Where
// they are missing the two fields are separated by nothing but a space, which
// only works because Chinese artist names carry no internal spaces; an
// underscore-joined duet credit has no boundary to find at all, so it drops.
const JWEE_BRACKETED_RE = /^(.+?)\s*《\s*(.+?)\s*》\s*.*?Pinyin\s+Karaoke/i;
const JWEE_BARE_RE = /^(\S+)\s+(.+?)\s*-?\s*Pinyin\s+Karaoke/i;

export function parseJwee(title: string): ParsedKaraokeTitle | null {
  const bracketed = title.match(JWEE_BRACKETED_RE);
  if (bracketed) {
    return {
      name: tidy(bracketed[2]),
      artistName: tidy(bracketed[1]),
      variant: null,
      catalogId: null,
      rank: RANK_PREFERRED,
    };
  }

  if (title.includes("_")) return null;
  const bare = title.match(JWEE_BARE_RE);
  if (!bare) return null;

  return {
    name: tidy(bare[2]),
    artistName: tidy(bare[1]),
    variant: null,
    catalogId: null,
    rank: RANK_PREFERRED,
  };
}

// KTV中文&拼音: "Artist - Song <markers>". This channel publishes each song
// twice and only one of the two is a karaoke track: 原聲 is the original
// master with the vocal still in it, and it is roughly half the catalog. That
// one is dropped outright rather than ranked below the instrumental, because
// a backing track with the singer already on it isn't a worse karaoke render,
// it isn't one at all. The keeper is marked 無人聲 / 消除人聲 / 伴唱 / 伴奏.
//
// As with Piano Karaoke, a spaced hyphen is tried first so that "A-Lin" stays
// one artist.
const KTV_PINYIN_FORMS: readonly RegExp[] = [
  /^(.+?)\s+[-－]\s+(.+?)\s*((?:【|✔|[-—]|無人聲|消除人聲|伴唱|伴奏|原聲|KTV).*)$/,
  /^(.+?)\s*[-－]\s*(.+?)\s*((?:【|✔|[-—]|無人聲|消除人聲|伴唱|伴奏|原聲|KTV).*)$/,
];

export function parseKtvPinyin(title: string): ParsedKaraokeTitle | null {
  for (const re of KTV_PINYIN_FORMS) {
    const match = title.match(re);
    if (!match) continue;

    const [, artistName, name, markers] = match;
    if (!/KTV/i.test(markers)) continue;
    if (/原聲/.test(markers)) continue;
    if (!/無人聲|消除人聲|伴唱|伴奏/.test(markers)) continue;

    return {
      name: tidy(name),
      artistName: tidy(artistName),
      variant: null,
      catalogId: null,
      rank: RANK_PREFERRED,
    };
  }

  return null;
}

// Strip to letters and digits so a bullet-separated title, a full-width
// comma, or "Mr." vs "Mr" can't decide whether a row matches. Accents go too,
// since nobody types them into a search. Only the Latin, Greek and Cyrillic
// ones: the marks that tell か from が are outside that range, and recomposing
// afterwards puts those and Hangul back together.
export function normalizeForMatch(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

// YouTube's channel search pads every response out to ~25-30 videos whether or
// not it has that many relevant ones. Searching Sing King for "Weezer Buddy
// Holly" returns 9 videos, none of them Weezer. So relevance has to be decided
// here: every word the user typed must appear somewhere in the parsed song and
// artist. That is what makes these channels usable without a catalog behind
// them, and it's why the parse has to come first.
export function matchesKeyword(
  song: Pick<ParsedKaraokeTitle, "name" | "artistName">,
  keyword: string,
): boolean {
  const haystack = normalizeForMatch(`${song.name} ${song.artistName}`);
  if (!haystack) return false;

  // How two names are joined is left out of it. The same duo is credited with
  // "&", with "and" or with a comma, so neither word is one to insist on.
  const tokens = keyword
    .split(/[\s&＆]+/)
    .map(normalizeForMatch)
    .filter((token) => token.length >= 2 && token !== "and");

  // A query of only one-character tokens (common for CJK) has nothing to
  // tokenize; fall back to the keyword as a single run.
  if (tokens.length === 0) {
    const whole = normalizeForMatch(keyword);
    return whole.length > 0 && haystack.includes(whole);
  }

  return tokens.every((token) => haystack.includes(token));
}
