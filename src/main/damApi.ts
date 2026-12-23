/* tslint:disable:max-classes-per-file */

import {
  AugmentedRequest,
  CacheOptions,
  DataSourceConfig,
  RESTDataSource,
} from "@apollo/datasource-rest";
import type { FetcherResponse } from "@apollo/utils.fetcher";
import type { KeyValueCache } from "@apollo/utils.keyvaluecache";
import DataLoader from "dataloader";
import nodeFetch from "node-fetch";
import promiseRetry from "promise-retry";

import proxyAgent from "./proxyAgent";

const BASE_MINSEI_REQUEST = {
  charset: "UTF-8",
  compAuthKey: "2/Qb9R@8s*",
  compId: "1",
  deviceId: "22",
  format: "json",
  serviceId: "1",
  contractId: "1",
};

// Structurally matches promise-retry's OperationOptions (from the "retry"
// package, which PnP does not allow importing directly since it is not a
// declared dependency).
// The login is memoized, so one that never settles would hang every DAM request
// after it, not only its own.
const LOGIN_TIMEOUT_MS = 20 * 1000;

export type RetryOptions = {
  retries?: number;
  factor?: number;
  minTimeout?: number;
  maxTimeout?: number;
  randomize?: boolean;
};

export type MinseiCredentialsProvider = () => Promise<{
  userCode: string;
  authToken: string;
}>;

interface MinseiResponse {
  message: string;
  status: string;
  statusCode: string;
}

interface MinseiLogin extends MinseiResponse {
  data: {
    authToken: string;
    damtomoId: string;
  };
}

interface MinseiStreamingUrls extends MinseiResponse {
  data: {
    karaokeContentsId: string;
  };
  list: {
    contentsId: string;
    duet: string;
    highBitrateUrl: string;
    lowBitrateUrl: string;
  }[];
}

export class MinseiAPI extends RESTDataSource {
  override baseURL = "https://win10.clubdam.com";
  credsProvider: MinseiCredentialsProvider;

  constructor(
    credsProvider: MinseiCredentialsProvider,
    options: DataSourceConfig,
  ) {
    super(options);
    this.credsProvider = credsProvider;
  }

  post<T>(url: string, data: object): Promise<T> {
    const body = Object.entries({
      ...BASE_MINSEI_REQUEST,
      ...data,
    })
      .map(([k, v]) => `${k}=${v}`)
      .join("&");
    console.debug(
      `[minsei] curl ${this.baseURL}${url} -d '${JSON.stringify(body)}'`,
    );
    return super.post(url, {
      body,
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "WindowsApplication",
        "win10-access-key": "mbAmgk3GuCOKAgL8dCQR",
      },
    });
  }

  parseBody(response: FetcherResponse): Promise<object | string> {
    if (response.headers.get("Content-Type") === "application/octet-stream") {
      // Binary payloads (e.g. scoring reference data) are returned as an
      // ArrayBuffer; the generic get<T>/post<T> callers cast it to the type
      // they expect, so the base's object|string return type is fine here.
      return response.arrayBuffer() as Promise<object>;
    } else {
      return super.parseBody(response);
    }
  }

  static checkError<T extends MinseiResponse>(data: T) {
    // statusCode 1005 seems to mean pagination continues
    if (data.statusCode !== "0000" && data.statusCode !== "1005") {
      throw new Error(`${data.status}: ${data.message}`);
    }
    return data;
  }

  static login(loginId: string, password: string) {
    return nodeFetch(
      `https://win10.clubdam.com/cwa/win/minsei/auth/LoginByDamtomoMemberId.api`,
      {
        agent: proxyAgent,
        method: "POST",
        body: `loginId=${loginId}&password=${password}&format=json`,
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": "WindowsApplication",
          "win10-access-key": "mbAmgk3GuCOKAgL8dCQR",
        },
        signal: AbortSignal.timeout(LOGIN_TIMEOUT_MS),
      },
    )
      .then(async (response) => {
        // win10.clubdam.com sits behind CloudFront and geo-blocks non-Japan
        // IPs with a 403 text/html page; parsing that as JSON surfaces as a
        // bare SyntaxError with no app frames.
        const bodyText = await response.text();
        if (!response.ok) {
          throw new Error(
            `DAM login failed: HTTP ${response.status} ${response.statusText} (win10.clubdam.com geo-blocks non-Japan IPs; check VPN/network)`,
          );
        }
        try {
          return JSON.parse(bodyText) as MinseiLogin;
        } catch {
          throw new Error(
            `DAM login failed: non-JSON response from win10.clubdam.com (likely geo-blocked; check VPN/network): ${bodyText.slice(0, 200)}`,
          );
        }
      })
      .then((data) => MinseiAPI.checkError(data));
  }

  getMusicStreamingUrls(requestNo: string, retryOptions?: RetryOptions) {
    // This endpoint seems to be flaky. Callers that need to fail fast (e.g.
    // the service health check) can pass tighter retryOptions; the default
    // is promise-retry's 10 retries with exponential backoff (~17 min).
    return promiseRetry(
      (retry) =>
        this.credsProvider()
          .then((creds) =>
            this.post<MinseiStreamingUrls>(
              "/cwa/win/minsei/music/playLog/GetMusicStreamingURL.api",
              { requestNo, ...creds },
            ),
          )
          .then(MinseiAPI.checkError)
          .catch((err) => {
            console.error(err);
            return retry(err);
          }),
      retryOptions,
    );
  }

  getScoringData(requestNo: string, retryOptions?: RetryOptions) {
    // This endpoint seems to be flaky. As with getMusicStreamingUrls, callers
    // on a path someone is waiting on can pass tighter retryOptions rather
    // than sit through the default ~17 minutes of backoff.
    return promiseRetry(
      (retry) =>
        this.credsProvider()
          .then((creds) =>
            this.post<object | ArrayBuffer>(
              "/cwa/win/minsei/scoring/GetScoringReferenceData.api",
              { requestNo, ...creds },
            ),
          )
          .then((body) => {
            if (!(body instanceof ArrayBuffer)) {
              return Promise.reject(
                "Scoring data was not returned in binary format",
              );
            }
            return body;
          })
          .catch((err) => {
            console.error(err);
            return retry(err);
          }),
      retryOptions,
    );
  }
}

const BASE_DKWEBSYS_REQUEST = {
  modelTypeCode: "2",
  minseiModelNum: "M1",
  compId: "1",
  authKey: "2/Qb9R@8s*",
};

interface DkwebsysReponse {
  result: {
    statusCode: string;
    message: string;
    detailMessage?: string;
  };
}

interface GetMusicDetailInfoResponse extends DkwebsysReponse {
  data: {
    artistCode: number;
    artist: string;
    requestNo: string;
    title: string;
    titleYomi_Kana: string;
    firstLine: string;
  };

  list: {
    mModelMusicInfoList: {
      highlightTieUp: string;
      shift: string;
      thumbnailType: string;
      thumbnailPath: string;
      guideVocal: string;
      playtime: string;
      contentTypeId: string;
      contentTypeName: string;
      scoreLevel: number;
      technicalLevel: number;
      scoreFlag: string;
      lyricsImageFlag: string;
      myListFlag: string;
      damTomoPublicVocalFlag: string;
      damTomoPublicMovieFlag: string;
      damTomoPublicRecordingFlag: string;
    }[];
  }[];
}

interface SearchMusicByKeywordResponse extends DkwebsysReponse {
  data: {
    totalCount: number;
  };
  list: {
    requestNo: string;
    title: string;
    titleYomi: string;
    artist: string;
    artistYomi: string;
  }[];
}

interface SearchArtistByKeywordResponse extends DkwebsysReponse {
  data: {
    totalCount: number;
  };
  list: {
    artist: string;
    artistCode: number;
    artistYomi: string;
    holdMusicCount: number;
  }[];
}

interface GetMusicListByArtistResponse extends DkwebsysReponse {
  data: {
    artistCode: number;
    artist: string;
    artistYomi_Kana: string;
    totalCount: number;
  };
  list: {
    requestNo: string;
    title: string;
    titleYomi: string;
    artist: string;
    artistYomi: string;
  }[];
}

export class DkwebsysAPI extends RESTDataSource {
  override baseURL = "https://csgw.clubdam.com";

  post<T>(url: string, data: object): Promise<T> {
    const body = {
      ...BASE_DKWEBSYS_REQUEST,
      ...data,
    };
    console.debug(
      `[dkwebsys] curl ${this.baseURL}${url} --json '${JSON.stringify(body)}'`,
    );
    return super.post(url, {
      body,
      headers: {
        "User-Agent": "WindowsApplication",
      },
    });
  }

  checkError<T extends DkwebsysReponse>(data: T) {
    if (data.result.statusCode !== "0000") {
      throw new Error(`${data.result.message}: ${data.result.detailMessage}`);
    }
    return data;
  }

  private musicDetailsInfoLoader = new DataLoader((requestNos) =>
    Promise.all(
      requestNos.map((requestNo) =>
        this.post<GetMusicDetailInfoResponse>(
          "/dkwebsys/search-api/GetMusicDetailInfoApi",
          { requestNo },
        ).then(this.checkError),
      ),
    ),
  );

  getMusicDetailsInfo(requestNo: string) {
    return this.musicDetailsInfoLoader.load(requestNo);
  }

  private musicByKeywordLoader = new DataLoader(
    (keys: readonly { keyword: string; pageNo: number }[]) =>
      Promise.all(
        keys.map((key) =>
          this.post<SearchMusicByKeywordResponse>(
            "/dkwebsys/search-api/SearchMusicByKeywordApi",
            {
              keyword: key.keyword,
              sort: "2",
              pageNo: key.pageNo.toString(),
              dispCount: "30",
            },
          ).then(this.checkError),
        ),
      ),
  );

  getMusicByKeyword(keyword: string, first: number, after: number) {
    const firstPage = Math.floor(after / 30) + 1;
    // At least one page even when first <= 0 (e.g. a GraphQL client that
    // omits `first` gets 0 via `args.first || 0`), so `data` (totalCount,
    // artist name/yomi) is still populated; results.reduce below relies on
    // a non-empty array.
    const pageCount = Math.max(1, Math.ceil(first / 30));

    return Promise.all(
      [...Array(pageCount).keys()].map((pageOffset) =>
        this.musicByKeywordLoader.load({
          keyword,
          pageNo: firstPage + pageOffset,
        }),
      ),
    )
      .then((results) =>
        results.reduce((acc, cur) => {
          acc.list = acc.list.concat(cur.list);
          return acc;
        }),
      )
      .then((result) => ({
        data: result.data,
        list: result.list.slice(after % 30, first),
      }));
  }

  private artistByKeywordLoader = new DataLoader(
    (keys: readonly { keyword: string; pageNo: number }[]) =>
      Promise.all(
        keys.map((key) =>
          this.post<SearchArtistByKeywordResponse>(
            "/dkwebsys/search-api/SearchArtistByKeywordApi",
            {
              keyword: key.keyword,
              sort: "2",
              pageNo: key.pageNo.toString(),
              dispCount: "30",
            },
          ).then(this.checkError),
        ),
      ),
  );

  getArtistByKeyword(keyword: string, first: number, after: number) {
    const firstPage = Math.floor(after / 30) + 1;
    // At least one page even when first <= 0 (e.g. a GraphQL client that
    // omits `first` gets 0 via `args.first || 0`), so `data` (totalCount,
    // artist name/yomi) is still populated; results.reduce below relies on
    // a non-empty array.
    const pageCount = Math.max(1, Math.ceil(first / 30));

    return Promise.all(
      [...Array(pageCount).keys()].map((pageOffset) =>
        this.artistByKeywordLoader.load({
          keyword,
          pageNo: firstPage + pageOffset,
        }),
      ),
    )
      .then((results) =>
        results.reduce((acc, cur) => {
          acc.list = acc.list.concat(cur.list);
          return acc;
        }),
      )
      .then((result) => ({
        data: result.data,
        list: result.list.slice(after % 30, first),
      }));
  }

  private musicListByArtistLoader = new DataLoader(
    (keys: readonly { artistCode: string; pageNo: number }[]) =>
      Promise.all(
        keys.map((key) =>
          this.post<GetMusicListByArtistResponse>(
            "/dkwebsys/search-api/GetMusicListByArtistApi",
            {
              artistCode: key.artistCode,
              sort: "2",
              pageNo: key.pageNo.toString(),
              dispCount: "30",
            },
          ).then(this.checkError),
        ),
      ),
  );

  getMusicListByArtist(artistCode: string, first: number, after: number) {
    const firstPage = Math.floor(after / 30) + 1;
    // At least one page even when first <= 0 (e.g. a GraphQL client that
    // omits `first` gets 0 via `args.first || 0`), so `data` (totalCount,
    // artist name/yomi) is still populated; results.reduce below relies on
    // a non-empty array.
    const pageCount = Math.max(1, Math.ceil(first / 30));

    return Promise.all(
      [...Array(pageCount).keys()].map((pageOffset) =>
        this.musicListByArtistLoader.load({
          artistCode,
          pageNo: firstPage + pageOffset,
        }),
      ),
    )
      .then((results) =>
        results.reduce((acc, cur) => {
          acc.list = acc.list.concat(cur.list);
          return acc;
        }),
      )
      .then((result) => ({
        data: result.data,
        list: result.list.slice(after % 30, first),
      }));
  }
}
