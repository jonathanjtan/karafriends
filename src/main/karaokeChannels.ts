import type { Innertube } from "youtubei.js";

import {
  matchesKeyword,
  normalizeForMatch,
  parseCcKaraoke,
  ParsedKaraokeTitle,
  parseEdkara,
  parseFunbox,
  parseGuangdongKtv,
  parseJwee,
  parseKarafun,
  parseKtvPinyin,
  parseKy,
  parseLemmyCaution,
  parsePianoKaraoke,
  parseSing2Piano,
  parseSingKing,
  parseTj,
  parseUtacchaoh,
  parseUtacchaoRomaji,
} from "./karaokeChannelTitles";
import mapWithConcurrency from "./mapWithConcurrency";

// Karaoke channels whose uploads follow a fixed title grammar, searched as if
// they were catalogs.
//
// The point of naming channels rather than searching YouTube at large: these
// publish nothing *but* karaoke renders, and each one titles every video the
// same way, so a title can be parsed back into a real (song, artist) pair
// instead of being dumped into the queue as a raw video title. That is the
// whole difference between "Neon Trees - Everybody Talks (Karaoke Version)"
// sitting in the song history and "Everybody Talks" by "Neon Trees".
//
// Several of them publish the same master twice, once with the guide-melody
// synth in the mix and once without (JP: ガイドなし / No Guide Melody;
// KR: 멜로디제거). For singing along, the no-guide render is the one you
// want, since a loud synth doubling the vocal line fights the singer, so
// `rank` prefers it and the standard render is the fallback. Every variant is
// labelled on the row rather than hidden, because "why is this the quiet one"
// is a worse mystery than an extra word in the list.

export interface KaraokeChannelDef {
  readonly key: string;
  readonly label: string;
  readonly language: string;
  readonly channelId: string;
  // Returns null for a video that isn't a parseable karaoke render on this
  // channel: trailers, sheet-music videos, channel announcements. Those are
  // dropped rather than guessed at.
  readonly parse: (title: string) => ParsedKaraokeTitle | null;
}

export const KARAOKE_CHANNELS: readonly KaraokeChannelDef[] = [
  {
    key: "singKing",
    label: "Sing King",
    language: "English",
    channelId: "UCwTRjvjVge51X-ILJ4i22ew",
    parse: parseSingKing,
  },
  {
    // Party Tyme titles every upload "Artist - Song (Karaoke Version)", which
    // is Sing King's grammar exactly, so it reuses the parser rather than
    // carrying a byte-identical copy. If either channel's titling drifts,
    // split them then and not before.
    key: "partyTyme",
    label: "Party Tyme",
    language: "English",
    channelId: "UCWLqO9ztz16a_Ko4YB9PnFQ",
    parse: parseSingKing,
  },
  {
    key: "karafun",
    label: "KaraFun",
    language: "English",
    channelId: "UCbqcG1rdt9LMwOJN4PyGTKg",
    parse: parseKarafun,
  },
  {
    key: "ccKaraoke",
    label: "CC Karaoke",
    language: "English",
    channelId: "UCwXOPyNfdUIhsM4NykfhPFw",
    parse: parseCcKaraoke,
  },
  {
    key: "funbox",
    label: "Funbox",
    language: "English",
    channelId: "UCtPzvwooQ18YZ8Wq8Hka60g",
    parse: parseFunbox,
  },
  {
    key: "lemmyCaution",
    label: "Lemmy Caution",
    language: "English",
    channelId: "UCg0i5aSL_2rhf4iztlLmLUQ",
    parse: parseLemmyCaution,
  },
  {
    key: "pianoKaraoke",
    label: "Piano Karaoke",
    language: "English",
    channelId: "UCxFoINrmEZxOgWMofuWsQcg",
    parse: parsePianoKaraoke,
  },
  {
    key: "sing2piano",
    label: "Sing2Piano",
    language: "English",
    channelId: "UCIk6z4gxI5ADYK7HmNiJvNg",
    parse: parseSing2Piano,
  },
  {
    key: "utacchaoh",
    label: "歌っちゃ王",
    language: "Japanese",
    channelId: "UC1tk9F5-MGXEq4LWnjmrtpA",
    parse: parseUtacchaoh,
  },
  {
    key: "utacchaoRomaji",
    label: "歌っちゃ王 (romaji)",
    language: "Japanese",
    channelId: "UChTtssL_18nTaObYPhH8nAw",
    parse: parseUtacchaoRomaji,
  },
  {
    key: "edkara",
    label: "EdKara",
    language: "Japanese",
    channelId: "UCRrNOLvQ1LztDKbXtxvDAEQ",
    parse: parseEdkara,
  },
  {
    key: "guangdongKtv",
    label: "廣東 KTV",
    language: "Cantonese",
    channelId: "UCRM8u1OeKNcHmKojukYHGdA",
    parse: parseGuangdongKtv,
  },
  {
    key: "jwee",
    label: "Jwee Karaoke",
    language: "Mandarin",
    channelId: "UChEiQszl4J1H4GspBOr7R3A",
    parse: parseJwee,
  },
  {
    key: "ktvPinyin",
    label: "KTV 中文&拼音",
    language: "Mandarin",
    channelId: "UC20CS2LC_JcLr2poleimOSQ",
    parse: parseKtvPinyin,
  },
  {
    key: "tj",
    label: "TJ 노래방",
    language: "Korean",
    channelId: "UCZUhx8ClCv6paFW7qi3qljg",
    parse: parseTj,
  },
  {
    key: "ky",
    label: "KY 금영",
    language: "Korean",
    channelId: "UCDqaUIUSJP5EVMEI178Zfag",
    parse: parseKy,
  },
];

export interface KaraokeChannelSong {
  // Channel-qualified so Relay's store can't merge two channels' rows: a video
  // id is unique, but the id also has to change when the same song is found
  // again from a different channel or the row would normalize onto whichever
  // arrived last. Same reasoning as SearchedSong's source-qualified id.
  readonly id: string;
  readonly videoId: string;
  readonly channelKey: string;
  readonly channelLabel: string;
  readonly name: string;
  readonly artistName: string;
  readonly variant: string | null;
  readonly catalogId: string | null;
  readonly playtime: number | null;
}

export interface KaraokeChannelSearchResult {
  readonly songs: KaraokeChannelSong[];
  readonly unavailableChannels: string[];
}

interface YoutubeChannelVideoItem {
  readonly type?: string;
  readonly id?: string;
  readonly is_live?: boolean;
  readonly title?: { text?: string };
  readonly duration?: { seconds?: number };
}

// Shorts (lyric snippets, announcements) and the hour-long every-key
// compilations are both real uploads on these channels and neither is a song
// you can queue. A TV-size anime opening is ~90s, so the floor has to sit
// under that.
const MIN_PLAYTIME_SEC = 75;
const MAX_PLAYTIME_SEC = 20 * 60;

const MAX_ROWS_PER_CHANNEL = 10;

// getChannel() is a request of its own before the search request, so caching
// the channel object halves the traffic of the fan-out. Cached
// forever (channel ids don't move) but evicted on failure, per the same rule
// as memoizeWithFailureEviction: a channel fetched while the network was down
// must not stay broken for the session.
const channelCache = new Map<
  string,
  Promise<Awaited<ReturnType<Innertube["getChannel"]>>>
>();

function getChannel(
  youtube: Innertube,
  channelId: string,
): Promise<Awaited<ReturnType<Innertube["getChannel"]>>> {
  const cached = channelCache.get(channelId);
  if (cached) return cached;

  const promise = youtube.getChannel(channelId).catch((error) => {
    if (channelCache.get(channelId) === promise) {
      channelCache.delete(channelId);
    }
    throw error;
  });
  channelCache.set(channelId, promise);
  return promise;
}

// The remocon debounces typing, but the fan-out still turns one search into
// one request per channel, and backing up a character re-runs a search that
// just ran. Short TTL because a channel's catalog does change (these upload
// daily). This is about a burst of near-identical searches, not about
// caching a catalog.
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
const SEARCH_CACHE_MAX_ENTRIES = 200;

const searchCache = new Map<
  string,
  { readonly at: number; readonly songs: KaraokeChannelSong[] }
>();

function readSearchCache(cacheKey: string): KaraokeChannelSong[] | null {
  const entry = searchCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() - entry.at > SEARCH_CACHE_TTL_MS) {
    searchCache.delete(cacheKey);
    return null;
  }
  return entry.songs;
}

function writeSearchCache(cacheKey: string, songs: KaraokeChannelSong[]): void {
  if (searchCache.size >= SEARCH_CACHE_MAX_ENTRIES) {
    const oldest = searchCache.keys().next();
    if (!oldest.done) searchCache.delete(oldest.value);
  }
  searchCache.set(cacheKey, { at: Date.now(), songs });
}

async function searchOneChannel(
  youtube: Innertube,
  channel: KaraokeChannelDef,
  keyword: string,
): Promise<KaraokeChannelSong[]> {
  const cacheKey = `${channel.key}:${keyword}`;
  const cached = readSearchCache(cacheKey);
  if (cached) return cached;

  const handle = await getChannel(youtube, channel.channelId);
  const results = await handle.search(keyword);
  const videos = (results.videos ?? []) as unknown as YoutubeChannelVideoItem[];

  const parsed: { song: KaraokeChannelSong; rank: number }[] = [];
  for (const video of videos) {
    if (!video.id || video.is_live) continue;

    const playtime = video.duration?.seconds ?? null;
    if (
      playtime !== null &&
      (playtime < MIN_PLAYTIME_SEC || playtime > MAX_PLAYTIME_SEC)
    ) {
      continue;
    }

    const title = video.title?.text;
    if (!title) continue;

    const fields = channel.parse(title);
    if (!fields) continue;
    if (!matchesKeyword(fields, keyword)) continue;

    parsed.push({
      song: {
        id: `${channel.key}:${video.id}`,
        videoId: video.id,
        channelKey: channel.key,
        channelLabel: channel.label,
        name: fields.name,
        artistName: fields.artistName,
        variant: fields.variant,
        catalogId: fields.catalogId,
        playtime,
      },
      rank: fields.rank,
    });
  }

  // One row per song per channel: the channels that publish a guide and a
  // no-guide render of the same master would otherwise fill the list with
  // pairs, and KY adds a chorus and both key shifts on top of that. The
  // preferred render wins and its variant tag says which one it is.
  const best = new Map<string, { song: KaraokeChannelSong; rank: number }>();
  for (const entry of parsed) {
    const key = `${normalizeForMatch(entry.song.name)}|${normalizeForMatch(
      entry.song.artistName,
    )}`;
    const existing = best.get(key);
    if (!existing || entry.rank < existing.rank) {
      best.set(key, entry);
    }
  }

  const songs = [...best.values()]
    .map(({ song }) => song)
    .slice(0, MAX_ROWS_PER_CHANNEL);

  writeSearchCache(cacheKey, songs);
  return songs;
}

// Round-robin rather than concatenate, so a channel that happens to answer
// with ten rows doesn't push every other channel below the fold. Same reason
// the merged DAM/JOYSOUND search interleaves.
function roundRobin<Item>(lists: Item[][]): Item[] {
  const merged: Item[] = [];
  const longest = Math.max(0, ...lists.map((list) => list.length));
  for (let i = 0; i < longest; i++) {
    for (const list of lists) {
      if (i < list.length) merged.push(list[i]);
    }
  }
  return merged;
}

// The fan-out is the one place karafriends can look like a scraper to
// YouTube, so it is worth being explicit about what is and isn't known here.
//
// There is no published rate limit to design against. This path is InnerTube
// (youtubei.js), YouTube's own internal API, called unauthenticated; YouTube
// commits to no quota for it and enforces with adaptive bot detection (429s,
// "Sign in to confirm you're not a bot") whose thresholds are unpublished and
// change. The official Data API v3 is the only place with a committed number,
// and at 100 quota units per search against a 10,000/day default it would buy
// roughly seven of these fan-outs a day, which is why this doesn't use it.
//
// So the budget is empirical: measured at 195 sequential channel searches
// with zero failures and no latency drift, roughly three times the request
// rate of a busy room. Volume is not the concern. Two things still are, and
// neither shows up in that measurement: a burst of every channel at once
// multiplied by however many phones are searching, and the fact that this
// shares an exit IP with yt-dlp, so search reputation is download reputation
// (see the karaoke-service-troubleshooting skill).
//
// Hence a cap rather than an unbounded Promise.all. It is insurance, not a
// measured need, and it is not free: unbounded runs ~570ms, 8 runs ~1000ms,
// 5 runs ~1500ms, because the requests are parallel I/O and every wave is
// wall time. 8 halves the peak burst for one wave of added latency. If 429s
// ever do appear, raise SEARCH_CACHE_TTL_MS before lowering this; the cache
// is what actually removes requests.
const SEARCH_CONCURRENCY = 8;

// youtubei.js waits minutes for a connection that has gone quiet, and the whole
// search waits for its slowest channel.
const CHANNEL_TIMEOUT_MS = 15 * 1000;

function searchOneChannelInTime(
  youtube: Innertube,
  channel: KaraokeChannelDef,
  keyword: string,
): Promise<KaraokeChannelSong[]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      // The request for the channel itself may be the one that hung, and it
      // would be handed to every later search.
      channelCache.delete(channel.channelId);
      reject(new Error(`no answer in ${CHANNEL_TIMEOUT_MS}ms`));
    }, CHANNEL_TIMEOUT_MS);
    searchOneChannel(youtube, channel, keyword)
      .then(resolve, reject)
      .finally(() => clearTimeout(timer));
  });
}

// mapWithConcurrency itself propagates a rejection like Promise.all; settle
// per channel here (Promise.allSettled semantics) so one channel failing
// (rate limit, renamed channel) can't fail the whole search.
async function settleOneChannel(
  youtube: Innertube,
  channel: KaraokeChannelDef,
  keyword: string,
): Promise<PromiseSettledResult<KaraokeChannelSong[]>> {
  try {
    return {
      status: "fulfilled",
      value: await searchOneChannelInTime(youtube, channel, keyword),
    };
  } catch (reason) {
    return { status: "rejected", reason };
  }
}

export async function searchKaraokeChannels(
  youtube: Innertube,
  keyword: string,
  channelKeys: readonly string[] | null,
): Promise<KaraokeChannelSearchResult> {
  const channels = channelKeys
    ? KARAOKE_CHANNELS.filter((channel) => channelKeys.includes(channel.key))
    : KARAOKE_CHANNELS;

  const settled = await mapWithConcurrency(
    channels,
    SEARCH_CONCURRENCY,
    (channel) => settleOneChannel(youtube, channel, keyword),
  );

  // One channel failing is normal (a rate limit, a channel that renamed) and
  // must not fail the search: the room can still sing off the other eight.
  const unavailableChannels: string[] = [];
  const perChannel: KaraokeChannelSong[][] = [];
  settled.forEach((result, index) => {
    if (result.status === "fulfilled") {
      perChannel.push(result.value);
      return;
    }
    unavailableChannels.push(channels[index].label);
    console.error(
      `[karaokeChannels] ${channels[index].key} search failed for "${keyword}"`,
      result.reason,
    );
  });

  return { songs: roundRobin(perChannel), unavailableChannels };
}
