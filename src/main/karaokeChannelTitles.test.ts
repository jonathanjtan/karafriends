import { strict as assert } from "assert";
// Only importable with the prefix, which this tslint does not know.
import { test } from "node:test"; // tslint:disable-line:no-implicit-dependencies

import {
  matchesKeyword,
  parseKtvPinyin,
  parsePianoKaraoke,
  parseSing2Piano,
  parseUtacchaoh,
  type ParsedKaraokeTitle,
} from "./karaokeChannelTitles.ts";

// [title, song, artist, variant], or [title, null] for one to be dropped.
type Case =
  | readonly [string, string, string, string | null]
  | readonly [string, null];

function check(
  parse: (title: string) => ParsedKaraokeTitle | null,
  cases: readonly Case[],
): void {
  for (const [title, name, artistName, variant] of cases) {
    const parsed = parse(title);
    assert.deepEqual(
      parsed && [parsed.name, parsed.artistName, parsed.variant],
      name === null ? null : [name, artistName, variant],
      title,
    );
  }
}

test("歌っちゃ王 titles split on the slash between song and artist", () => {
  check(parseUtacchaoh, [
    ["【カラオケ】Lemon / 米津玄師", "Lemon", "米津玄師", "guide melody"],
    [
      "【ガイドなし】Lemon/米津玄師【カラオケ】",
      "Lemon",
      "米津玄師",
      "no guide",
    ],
    [
      "【カラオケ】勇者 / YOASOBI | 葬送のフリーレンOP",
      "勇者",
      "YOASOBI",
      "guide melody",
    ],
    ["【カラオケ】A/B / Artist", "A/B", "Artist", "guide melody"],
    ["【ガイドなし】A/B/Artist【カラオケ】", "A/B", "Artist", "no guide"],
    [
      "【カラオケ】Thunderstruck / AC/DC",
      "Thunderstruck",
      "AC/DC",
      "guide melody",
    ],
    ["【カラオケ】猫 / DISH//", "猫", "DISH//", "guide melody"],
    ["【ガイドなし】猫/DISH//【カラオケ】", "猫", "DISH//", "no guide"],
    ["【カラオケ】スラッシュなし", null],
    ["【立体音響カラオケ】猫 / DISH//", null],
  ]);
});

test("Piano Karaoke titles keep the hyphens inside names", () => {
  check(parsePianoKaraoke, [
    [
      "Someone Like You - Adele - Piano Karaoke Instrumental",
      "Someone Like You",
      "Adele",
      "piano",
    ],
    [
      "Creep (LOWER -3) - Radiohead - Piano Karaoke",
      "Creep",
      "Radiohead",
      "piano, lower key",
    ],
    [
      "Anti-Hero - Taylor Swift - Piano Karaoke Instrumental",
      "Anti-Hero",
      "Taylor Swift",
      "piano",
    ],
    [
      "Un-Break My Heart (HIGHER +2) - Toni Braxton - Piano Karaoke Instrumental",
      "Un-Break My Heart",
      "Toni Braxton",
      "piano, higher key",
    ],
    [
      "Empire State of Mind - Jay-Z - Piano Karaoke Instrumental (chill out version)",
      "Empire State of Mind",
      "Jay-Z",
      "piano",
    ],
    // Separators without their spaces still parse.
    ["Hello-Adele-Piano Karaoke", "Hello", "Adele", "piano"],
    ["Hello- Adele - Piano Karaoke", "Hello", "Adele", "piano"],
    ["Channel trailer", null],
  ]);
});

test("KTV中文&拼音 titles keep the hyphens inside names", () => {
  check(parseKtvPinyin, [
    ["周杰倫 - 晴天 【KTV 無人聲】", "晴天", "周杰倫", null],
    ["周杰倫 - 晴天 - KTV 消除人聲", "晴天", "周杰倫", null],
    [
      "A-Lin - 給我一個理由忘記 【KTV 無人聲】",
      "給我一個理由忘記",
      "A-Lin",
      null,
    ],
    ["周杰倫 - 晴天 KTV 伴奏", "晴天", "周杰倫", null],
    ["周杰倫 - 晴天 伴奏 KTV", "晴天", "周杰倫", null],
    // Separators without their spaces still parse, also when the only spaced
    // hyphen is the one before the markers.
    ["周杰倫－晴天 【KTV 無人聲】", "晴天", "周杰倫", null],
    ["周杰倫-晴天 - KTV 無人聲", "晴天", "周杰倫", null],
    // The vocal is still in these.
    ["周杰倫 - 晴天 【KTV 原聲】", null],
    ["A-Lin - 給我一個理由忘記 KTV 原聲", null],
    ["周杰倫 - 晴天", null],
  ]);
});

test("Sing2Piano titles never lose the key tag", () => {
  check(parseSing2Piano, [
    ["Hello Karaoke | Adele (Karaoke Piano)", "Hello", "Adele", "piano"],
    ["Adele - Hello (Piano Karaoke Instrumental)", "Hello", "Adele", "piano"],
    [
      "Adele - Hello (Lower Key) Piano Karaoke",
      "Hello",
      "Adele",
      "piano, lower key",
    ],
    [
      "Adele - Hello (Piano Karaoke Instrumental) Higher Key",
      "Hello",
      "Adele",
      "piano, higher key",
    ],
    [
      "Adele - Hello (Piano Karaoke Instrumental) (Lower Key)",
      "Hello",
      "Adele",
      "piano, lower key",
    ],
    [
      "I Will Always Love You (Piano Karaoke Instrumental) Whitney Houston",
      "I Will Always Love You",
      "Whitney Houston",
      "piano",
    ],
    [
      "I Will Always Love You (Piano Karaoke Instrumental) Whitney Houston (Lower Key)",
      "I Will Always Love You",
      "Whitney Houston",
      "piano, lower key",
    ],
    // No artist in the title, with or without a key tag where one would be.
    ["Silent Night (Piano Karaoke)", null],
    ["Silent Night (Piano Karaoke) (Lower Key)", null],
    ["Silent Night (Piano Karaoke) Lower Key", null],
    ["Adele - Hello (Piano Karaoke Demo)", null],
  ]);
});

const matches = (keyword: string, name: string, artistName: string) =>
  matchesKeyword({ name, artistName }, keyword);

test("a search needs every word in the song or the artist", () => {
  assert.equal(matches("weezer buddy holly", "Buddy Holly", "Weezer"), true);
  assert.equal(matches("weezer buddy holly", "Buddy", "Weezer"), false);
  assert.equal(matches("恋", "恋", "星野源"), true);
  assert.equal(matches("愛", "恋", "星野源"), false);
});

test("a search ignores accents on either side", () => {
  assert.equal(matches("beyonce halo", "Halo", "Beyoncé"), true);
  assert.equal(matches("beyoncé halo", "Halo", "Beyonce"), true);
  assert.equal(
    matches("motley crue", "Kickstart My Heart", "Mötley Crüe"),
    true,
  );
});

test("a search still tells voiced kana apart, and keeps Hangul whole", () => {
  assert.equal(matches("かき", "がぎ", "x"), false);
  assert.equal(matches("ガギ", "カキ", "x"), false);
  assert.equal(matches("ガギ", "ｶﾞｷﾞ", "x"), true);
  assert.equal(matches("좋은 날", "좋은 날", "아이유"), true);
  assert.equal(matches("조으", "좋은 날", "아이유"), false);
});

test("a search doesn't care how two names are joined", () => {
  const joined = ["&", "＆", "and"];
  for (const typed of joined) {
    for (const credited of joined) {
      const artist = `Simon ${credited} Garfunkel`;
      assert.equal(
        matches(`simon ${typed} garfunkel`, "The Boxer", artist),
        true,
        `${typed} for ${credited}`,
      );
    }
  }
  assert.equal(
    matches("earth wind and fire", "September", "Earth, Wind & Fire"),
    true,
  );
  assert.equal(
    matches("simon&garfunkel", "The Boxer", "Simon and Garfunkel"),
    true,
  );
  assert.equal(matches("hall & oates", "Maneater", "Hall Oates"), true);
  assert.equal(matches("r&b", "R&B", "x"), true);
  assert.equal(matches("r&b", "Halo", "Beyoncé"), false);
  assert.equal(matches("simon and garfunkel", "Halo", "Garfunkel"), false);
});
