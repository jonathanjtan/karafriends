import { DataSourceConfig, RESTDataSource } from "@apollo/datasource-rest";
import type { KeyValueCache } from "@apollo/utils.keyvaluecache";
import nodeFetch from "node-fetch";
import promiseRetry from "promise-retry";
import invariant from "ts-invariant";

import type { RetryOptions } from "./damApi";
import proxyAgent from "./proxyAgent";

// XSRF-TOKEN must be in here: sound-cafe now uses Spring's
// CookieCsrfTokenRepository, which compares the CSRF request header against
// this cookie, so failing to send it back is a 403.
const COOKIE_IDS: string[] = [
  "AWSALB",
  "AWSALBCORS",
  "JSESSIONID",
  "XSRF-TOKEN",
];

export type JoysoundCredentialsProvider = () => Promise<{
  cookies: JoysoundCookies;
  csrfToken: string;
}>;

interface JoysoundCookies {
  AWSALB: string;
  AWSALBCORS: string;
  JSESSIONID: string;
  "XSRF-TOKEN": string;
}

interface JoysoundArtistListItem {
  selSongNo: null;
  songName: null;
  artistName: string;
  serviceTypeList: null;
  artistId_digi: string;
}

interface JoysoundMovieList {
  slc: string;
  movie: JoysoundMovieUrlList;
}

interface JoysoundMovieUrlList {
  [index: string]: string;
}

interface JoysoundSongDetail {
  name: string;
  artistName: string;
  lyricsPreview: string;
  tieUp: string;
}

interface JoysoundSongListItem {
  selSongNo: string;
  songName: string;
  artistName: string;
  serviceTypeList: ServiceTypeData[];
  artistId_digi: string;
}

export interface JoysoundSongRawData {
  slc: string;
  telop: string;
  ogg: string;
  streaming_wifi_url: string;
}

interface ServiceTypeData {
  serviceType: string;
}

function generateCookieString(cookies: JoysoundCookies) {
  // Skip cookies not yet received: sending `JSESSIONID=` with an empty value
  // is not the same as omitting it.
  return COOKIE_IDS.filter(
    (cookieId) => cookies[cookieId as keyof JoysoundCookies],
  )
    .map(
      (cookieId) => cookieId + "=" + cookies[cookieId as keyof JoysoundCookies],
    )
    .join("; ");
}

// Accumulates whatever cookies this response carried, leaving the rest of
// `target` alone. sound-cafe withholds JSESSIONID until authentication, so
// not every cookie id is present in every response. A missing cookie and a
// geo-block look identical at this layer: a blocked exit returns 403 with no
// Set-Cookie at all, so callers that need to tell those apart must check the
// status, not this function.
function parseCookies(setCookie: string, target: JoysoundCookies) {
  for (const cookieId of COOKIE_IDS) {
    const matchData = setCookie.match(new RegExp(cookieId + "=([^;]+);"));

    if (matchData) {
      target[cookieId as keyof JoysoundCookies] = matchData[1];
    }
  }
}

type NodeFetchResponse = Awaited<ReturnType<typeof nodeFetch>>;

// The login is memoized, so one that never settles would hang every JOYSOUND
// request after it, not only its own.
const LOGIN_TIMEOUT_MS = 20 * 1000;

// A session is only given up for dead once it is old enough to have expired, so
// a rejected login can't turn into a new login for every search.
const RELOGIN_MIN_AGE_MS = 15 * 60 * 1000;

// Verifies a login step's HTTP status before the caller trusts its body or
// Set-Cookie header. A geo-blocked exit answers every sound-cafe.jp request
// with 403 and no Set-Cookie at all, which otherwise surfaces downstream as
// an opaque `invariant` failure on the missing cookie instead of naming the
// actual cause.
function assertLoginStepStatus(
  resp: NodeFetchResponse,
  step: string,
  host: string,
  isExpected: (status: number) => boolean,
): NodeFetchResponse {
  if (!isExpected(resp.status)) {
    throw new Error(
      `JOYSOUND login failed at ${step} (${host}): unexpected HTTP status ${resp.status}`,
    );
  }
  return resp;
}

// Song detail is static catalog data, and the remocon re-requests it on every
// song-page visit (plus suggestedYoutubeVideos fetches it again right after).
// JoysoundAPI instances are per-GraphQL-request, so memoize across instances
// at module level; failures are evicted so an error doesn't stick.
const songDetailCache: Map<string, Promise<JoysoundSongDetail>> = new Map();

function unescapeJoysoundString(str: string) {
  const htmlEntities = {
    nbsp: " ",
    cent: "¢",
    pound: "£",
    yen: "¥",
    euro: "€",
    copy: "©",
    reg: "®",
    lt: "<",
    gt: ">",
    quot: '"',
    amp: "&",
    apos: "'",
  };

  return str.replace(/\&([^;]+);/g, (entity: string, entityCode: string) => {
    let match;

    if (htmlEntities[entityCode as keyof typeof htmlEntities] !== undefined) {
      return htmlEntities[entityCode as keyof typeof htmlEntities];
    }

    match = entityCode.match(/^#x([\da-fA-F]+)$/);

    if (match) {
      return String.fromCharCode(parseInt(match[1], 16));
    }

    match = entityCode.match(/^#(\d+)$/);

    if (match) {
      return String.fromCharCode(parseInt(match[1], 10));
    }

    return entity;
  });
}

export class JoysoundAPI extends RESTDataSource {
  override baseURL = "https://www.sound-cafe.jp";
  credsProvider: JoysoundCredentialsProvider;

  constructor(
    credsProvider: JoysoundCredentialsProvider,
    options: DataSourceConfig,
  ) {
    super(options);
    this.credsProvider = credsProvider;
  }

  async post<T>(
    url: string,
    data: object,
    mayLogInAgain: boolean = true,
  ): Promise<T> {
    // Values must be percent-encoded: raw UTF-8 Japanese happens to survive
    // an x-www-form-urlencoded body, but a literal % (e.g. searching
    // 勇気100%), & or = corrupts it, and sound-cafe answers 400.
    const body = Object.entries(data)
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join("&");

    const creds = await this.credsProvider();

    console.debug(
      `[joysound] curl ${
        this.baseURL
      }${url} -d "${body}" -H "Content-Type: application/x-www-form-urlencoded; charset=UTF-8" -H "Cookie: ${generateCookieString(
        creds.cookies,
      )}" -H "X-CSRF-TOKEN: ${creds.csrfToken}" -H "X-XSRF-TOKEN: ${creds.csrfToken}"`,
    );

    const result = await super.post<T | string>(url, {
      body,
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        Cookie: generateCookieString(creds.cookies),
        Referer: "https://www.sound-cafe.jp/player",
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:109.0) Gecko/20100101 Firefox/112.0",
        // Both headers are sent on purpose: sound-cafe's CookieCsrfTokenRepository
        // reads X-XSRF-TOKEN, and X-CSRF-TOKEN alone 403s every API call.
        // Sending both keeps this compatible with either check.
        "X-CSRF-TOKEN": creds.csrfToken,
        "X-XSRF-TOKEN": creds.csrfToken,
      },
    });

    // A dead session isn't an HTTP error here: sound-cafe redirects to its
    // login page, and the page comes back as a 200. Passed along as if it were
    // the JSON asked for, it takes down whatever reads it next. In the merged
    // search that is the DAM half too, and the health check calls it healthy.
    if (typeof result === "string") {
      // Log in again and repeat the request, so the search that found the
      // session dead still answers. Requests made alongside this one find the
      // new login already under way.
      if (mayLogInAgain && (await this.logInAgain(creds))) {
        return this.post<T>(url, data, false);
      }
      throw new Error(
        `JOYSOUND answered ${url} with a page instead of JSON (session expired, or the login was rejected)`,
      );
    }

    return result;
  }

  // Whether a request that failed with these credentials is worth repeating.
  private async logInAgain(
    failed: Awaited<ReturnType<JoysoundCredentialsProvider>>,
  ) {
    const provider = this.credsProvider as JoysoundCredentialsProvider & {
      resetIfOlderThan?: (ms: number) => boolean;
    };
    provider.resetIfOlderThan?.(RELOGIN_MIN_AGE_MS);
    return (await provider()) !== failed;
  }

  getArtistListByKeyword(keyword: string, start: number, count: number) {
    return this.post<JoysoundArtistListItem[]>("/search/artist/list", {
      keyword,
      match: "partial",
      sort: "name",
      order: "asc",
      start: start.toString(),
      count: count.toString(),
    });
  }

  async getMovieUrls(id: string, retryOptions?: RetryOptions) {
    return promiseRetry((retryFn, retryCount: number) => {
      console.log(`contentsInfo for songId: ${id}, retry no. ${retryCount}`);

      return this.post<JoysoundMovieList>("/player/contentsInfo", {
        songNumber: id,
        serviceType: "003000761",
      }).catch(retryFn);
    }, retryOptions);
  }

  getSongDetail(id: string): Promise<JoysoundSongDetail> {
    const cached = songDetailCache.get(id);
    if (cached) return cached;

    const promise = this.fetchSongDetail(id).catch((error) => {
      songDetailCache.delete(id);
      throw error;
    });
    songDetailCache.set(id, promise);

    return promise;
  }

  private async fetchSongDetail(
    id: string,
    mayLogInAgain: boolean = true,
  ): Promise<JoysoundSongDetail> {
    const creds = await this.credsProvider();

    const data = await this.get(`songdetail/${id}`, {
      headers: { Cookie: generateCookieString(creds.cookies) },
    });

    const re = new RegExp(
      /<div class="flex items-center w-full border-b border-gray">([^<>]*)/,
      "g",
    );

    const results: string[] = [];

    for (const matchData of data.matchAll(re)) {
      results.push(matchData[1]);
    }

    // The login page has none of them, and that is what a dead session gets.
    if (
      results.length === 0 &&
      mayLogInAgain &&
      (await this.logInAgain(creds))
    ) {
      return this.fetchSongDetail(id, false);
    }

    const name = results[0];
    invariant(name);

    const artistName = results[1];
    invariant(artistName);

    const tieUp = results[2];
    invariant(tieUp !== undefined);

    const lyricsPreviewMatch = data.match(
      /<div class="flex items-center w-full border-b select-none border-gray">([^<>]*)/,
    );
    const lyricsPreview = lyricsPreviewMatch?.[1];
    invariant(lyricsPreview !== undefined);

    const payload: JoysoundSongDetail = {
      name: unescapeJoysoundString(name),
      artistName: unescapeJoysoundString(artistName),
      lyricsPreview: unescapeJoysoundString(lyricsPreview),
      tieUp: unescapeJoysoundString(tieUp),
    };

    return payload;
  }

  getSongListByArtist(artistId: string, start: number, count: number) {
    return this.post<JoysoundSongListItem[]>("/search/artist/song/list", {
      artistId,
      sort: "popular",
      order: "asc",
      start: start.toString(),
      count: count.toString(),
    });
  }

  getSongListByKeyword(keyword: string, start: number, count: number) {
    return this.post<JoysoundSongListItem[]>("/search/song/list", {
      keyword,
      match: "partial",
      sort: "popular",
      order: "asc",
      start: start.toString(),
      count: count.toString(),
    });
  }

  // The default is promise-retry's 10 retries over ~17 minutes, which only
  // suits work nobody is waiting on. Everything else passes tighter ones.
  async getSongRawData(id: string, retryOptions?: RetryOptions) {
    return promiseRetry((retryFn, retryCount: number) => {
      console.log(`getFME for songId: ${id}, retry no. ${retryCount}`);

      return this.post<JoysoundSongRawData>("/player/getFME", {
        songNumber: id,
        serviceType: "003000761",
      }).catch(retryFn);
    }, retryOptions);
  }

  static async login(email: string, password: string) {
    const loginCookies: JoysoundCookies = {
      AWSALB: "",
      AWSALBCORS: "",
      JSESSIONID: "",
      "XSRF-TOKEN": "",
    };

    const signal = AbortSignal.timeout(LOGIN_TIMEOUT_MS);

    const csrfToken = await nodeFetch("https://www.sound-cafe.jp/login", {
      agent: proxyAgent,
      signal,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:109.0) Gecko/20100101 Firefox/112.0",
      },
    })
      .then((resp) => {
        assertLoginStepStatus(
          resp,
          "GET /login",
          "www.sound-cafe.jp",
          (status) => status === 200,
        );

        const setCookie = resp.headers.get("set-cookie");
        invariant(setCookie);

        parseCookies(setCookie, loginCookies);

        return resp.text();
      })
      .then((respBody) => {
        const matchData = respBody.match(
          /<meta name="_csrf" content="([^"]+)" \/>/,
        );
        invariant(matchData);

        return matchData[1];
      });

    return nodeFetch("https://www.sound-cafe.jp/login/check", {
      agent: proxyAgent,
      signal,
      method: "POST",
      body: `mailAddress=${email}&password=${password}`,
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        Cookie: generateCookieString(loginCookies),
        Origin: "https://www.sound-cafe.jp",
        Referer: "https:/www.sound-cafe.jp/login",
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:109.0) Gecko/20100101 Firefox/112.0",
        "X-CSRF-TOKEN": csrfToken,
        "X-XSRF-TOKEN": csrfToken,
        "X-Requested-With": "XMLHttpRequest",
      },
    })
      .then((resp) => {
        assertLoginStepStatus(
          resp,
          "POST /login/check",
          "www.sound-cafe.jp",
          (status) => status === 200,
        );

        const setCookie = resp.headers.get("set-cookie");
        invariant(setCookie);

        parseCookies(setCookie, loginCookies);

        return nodeFetch("https://www.sound-cafe.jp/login", {
          agent: proxyAgent,
          signal,
          method: "POST",
          body: `_csrf=${csrfToken}&mailAddress=${email}&password=${password}`,
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Cookie: generateCookieString(loginCookies),
            Origin: "https://www.sound-cafe.jp",
            Referer: "https:/www.sound-cafe.jp/login",
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:109.0) Gecko/20100101 Firefox/112.0",
          },
          redirect: "manual",
        });
      })
      .then((resp) => {
        // The Spring Security login endpoint redirects (302) on both success
        // and failure (e.g. back to /login?error); either way it is a 3xx,
        // not the 403 a geo-blocked exit would answer with instead.
        assertLoginStepStatus(
          resp,
          "POST /login (submit)",
          "www.sound-cafe.jp",
          (status) => status >= 300 && status < 400,
        );

        const setCookie = resp.headers.get("set-cookie");
        invariant(setCookie);

        parseCookies(setCookie, loginCookies);

        return nodeFetch("https://www.sound-cafe.jp", {
          agent: proxyAgent,
          signal,
          headers: {
            Cookie: generateCookieString(loginCookies),
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:109.0) Gecko/20100101 Firefox/112.0",
          },
        });
      })
      .then((resp) => {
        assertLoginStepStatus(
          resp,
          "GET / (post-login)",
          "www.sound-cafe.jp",
          (status) => status === 200,
        );

        const setCookie = resp.headers.get("set-cookie");
        invariant(setCookie);

        parseCookies(setCookie, loginCookies);

        return resp.text();
      })
      .then((respBody) => {
        const matchData = respBody.match(
          /<meta name="_csrf" content="([^"]+)" \/>/,
        );
        invariant(matchData);

        return {
          cookies: loginCookies,
          csrfToken: matchData[1],
        };
      });
  }
}
