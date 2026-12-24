export interface RomajiSearch<T> {
  // Everything found, across every reading that was tried.
  readonly result: T;
  // The keyword most of these rows came from: the literal one, or the kana
  // reading that produced the most of them. When several readings contribute
  // (uncommon: DAM and JOYSOUND both match by reading, so あいどる and
  // アイドル usually return the same rows and dedupe into one set), later
  // pages follow the dominant one, and the others stop at their first page.
  readonly effectiveKeyword: string;
  // What effectiveKeyword returned on its own. Whether there is a next page
  // has to be read off this: the next page is that keyword's, and the merged
  // list's length says nothing about it.
  readonly effectiveResult: T;
}

// Combines one page of the same search made under several keywords, the
// literal one first. `merge` must keep every row it is given. The cursor moves
// the effective keyword a whole page forward, so a row trimmed here to keep the
// page to its usual size would never be shown on any page.
export function mergeReadings<T>(
  literal: { readonly keyword: string; readonly result: T },
  candidates: ReadonlyArray<{ readonly keyword: string; readonly result: T }>,
  count: (result: T) => number,
  merge: (a: T, b: T) => T,
): RomajiSearch<T> {
  let result = literal.result;
  let effective = literal;

  for (const candidate of candidates) {
    if (count(candidate.result) === 0) continue;

    result =
      count(result) === 0 ? candidate.result : merge(result, candidate.result);
    if (count(candidate.result) > count(effective.result)) {
      effective = candidate;
    }
  }

  return {
    result,
    effectiveKeyword: effective.keyword,
    effectiveResult: effective.result,
  };
}

// The ways to read a query as romaji. A Japanese keyboard can type full-width
// letters, a phone's autocomplete leaves a space behind, and Japanese titles
// have no spaces between words, so the words are tried joined up as well as
// apart.
export function romajiSpellings(keyword: string): string[] {
  const typed = keyword.normalize("NFKC").trim();
  if (!typed) return [];
  return [...new Set([typed, typed.replace(/\s+/g, "")])];
}
