import { strict as assert } from "assert";
// Only importable with the prefix, which this tslint does not know.
import { test } from "node:test"; // tslint:disable-line:no-implicit-dependencies

import { mergeReadings, romajiSpellings } from "./romajiSearch.ts";

const PAGE_SIZE = 30;

function rows(prefix: string, total: number): string[] {
  return Array.from({ length: total }, (_, i) => `${prefix}${i + 1}`);
}

// Pages through a catalog the way the search resolvers do: every reading on the
// first page, then the effective one alone from the next page of offsets.
function pageThrough(catalog: Record<string, string[]>): string[][] {
  const [literal, ...readings] = Object.keys(catalog);
  const search = (reading: string, offset: number) => ({
    keyword: reading,
    result: catalog[reading].slice(offset, offset + PAGE_SIZE),
  });

  const pages: string[][] = [];
  let keyword = literal;
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = mergeReadings(
      search(keyword, offset),
      offset === 0 ? readings.map((reading) => search(reading, 0)) : [],
      (result) => result.length,
      (a, b) => [...new Set([...a, ...b])],
    );
    pages.push(page.result);
    if (page.effectiveResult.length !== PAGE_SIZE) return pages;
    keyword = page.effectiveKeyword;
  }
}

test("the reading with the most rows is paged without a gap", () => {
  const kana = rows("さくら", 100);
  const pages = pageThrough({ sakura: rows("sakura", 15), さくら: kana });

  assert.equal(pages[0].length, 45);
  assert.deepEqual(
    pages.flat().filter((row) => row.startsWith("さくら")),
    kana,
  );
});

test("a full literal page does not push out the kana rows", () => {
  const pages = pageThrough({
    sakura: rows("sakura", 45),
    さくら: rows("さくら", 200),
  });

  assert.deepEqual(
    pages.map((page) => page.length),
    [60, 15],
  );
});

test("short readings that add up to a full page offer no next page", () => {
  const pages = pageThrough({
    sakura: rows("sakura", 20),
    さくら: rows("さくら", 20),
  });

  assert.deepEqual(
    pages.map((page) => page.length),
    [40],
  );
});

test("a literal search that finds nothing hands over to the reading", () => {
  const search = mergeReadings(
    { keyword: "aidoru", result: [] as string[] },
    [
      { keyword: "あいどる", result: ["アイドル"] },
      { keyword: "アイドル", result: ["アイドル"] },
    ],
    (result) => result.length,
    (a, b) => [...new Set([...a, ...b])],
  );

  assert.deepEqual(search, {
    result: ["アイドル"],
    effectiveKeyword: "あいどる",
    effectiveResult: ["アイドル"],
  });
});

test("romaji is spelled the same however it was typed", () => {
  for (const typed of [
    "yoru ni kakeru",
    "yoru ni kakeru ",
    "ｙｏｒｕ　ｎｉ　ｋａｋｅｒｕ",
  ]) {
    assert.deepEqual(romajiSpellings(typed), [
      "yoru ni kakeru",
      "yorunikakeru",
    ]);
  }
  assert.deepEqual(romajiSpellings("aidoru"), ["aidoru"]);
  assert.deepEqual(romajiSpellings("　 "), []);
});
