import { invariant } from "ts-invariant";

import { createClient } from "graphql-ws";
import {
  Environment,
  Network,
  Observable,
  RecordSource,
  RequestParameters,
  Store,
  Variables,
} from "relay-runtime";

import { AccessIdentity } from "./access";

// Set by the phone page, so that main can apply supervised mode. The TV leaves it
// alone: main lets a request that doesn't say who sent it do anything.
let readIdentity: (() => AccessIdentity) | undefined;

export function sendIdentity(read: () => AccessIdentity) {
  readIdentity = read;
}

function fetchQuery(request: RequestParameters, variables: Variables) {
  return Observable.create((sink) => {
    // Relay stops waiting for a request that nothing needs any more, but the
    // browser would keep its connection. It only allows six at a time, and with
    // all of them stuck after a lost connection, no new request gets out.
    const controller = new AbortController();

    fetch(
      window.karafriends !== undefined
        ? `http://localhost:${
            window.karafriends.karafriendsConfig().remoconPort
          }/graphql`
        : "/graphql",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          query: request.text,
          variables,
          extensions:
            request.operationKind === "mutation" && readIdentity
              ? { identity: readIdentity() }
              : undefined,
        }),
        signal: controller.signal,
      },
    )
      .then((response) => response.json())
      .then(
        (response) => {
          sink.next(response);
          sink.complete();
        },
        (error) => {
          if (!controller.signal.aborted) sink.error(error);
        },
      );

    return () => controller.abort();
  });
}

function getSubscriptionUrl(): string {
  if (window.karafriends !== undefined) {
    return `ws://localhost:${
      window.karafriends.karafriendsConfig().remoconPort
    }/graphql`;
  }

  const wsProtocol = window.location.protocol === "https:" ? "wss" : "ws";

  return `${wsProtocol}://${window.location.hostname}:${window.location.port}/graphql`;
}

// Fired on window whenever the subscription websocket (re)connects, so
// synced-setting hooks can refetch values that changed while disconnected.
// Without this, and without infinite retries, a client left open across a
// server restart exhausted graphql-ws's default 5 retry attempts (~30s of
// backoff, less than a dev rebuild), permanently lost its subscriptions, and
// displayed stale state until a manual reload.
export const WS_RECONNECTED_EVENT = "karafriends:ws-reconnected";

// A phone that slept through its WiFi dropping can wake up holding a socket the
// server gave up on long ago, with nothing to tell it so. Ping, and treat no
// answer as a disconnect. terminate() rather than closing the socket: the
// browser waits about a minute for a dead peer to answer a close. The TV talks to
// its own machine, so there an unanswered ping would only mean that it was busy,
// and reconnecting could miss a skip.
const PING_INTERVAL_MS = 10 * 1000;
const PONG_TIMEOUT_MS = 5 * 1000;
let pongTimer: ReturnType<typeof setTimeout> | undefined;

const subscriptionClient = createClient({
  keepAlive: window.karafriends === undefined ? PING_INTERVAL_MS : 0,
  url: getSubscriptionUrl(),
  retryAttempts: Infinity,
  shouldRetry: () => true,
  // graphql-ws's default retry wait is uncapped exponential backoff, so a
  // server that takes a while to come up (kuromoji dictionary load at
  // launch, a dev rebuild) could strand clients in a minutes-long gap
  // between attempts. Subscriptions (and the WS_RECONNECTED refetch that
  // rescues stale settings) stayed dead the whole time. Cap the wait so
  // clients reconnect within seconds of the server being ready.
  retryWait: async (retries) => {
    const delayMs = Math.min(1000 * 2 ** retries, 10000);
    await new Promise((resolve) =>
      setTimeout(resolve, delayMs + Math.random() * 500),
    );
  },
  on: {
    connected: () => window.dispatchEvent(new Event(WS_RECONNECTED_EVENT)),
    ping: (received) => {
      if (received) return;
      clearTimeout(pongTimer);
      pongTimer = setTimeout(
        () => subscriptionClient.terminate(),
        PONG_TIMEOUT_MS,
      );
    },
    pong: (received) => {
      if (received) clearTimeout(pongTimer);
    },
    // Or a ping left unanswered by the old socket ends the next one.
    closed: () => clearTimeout(pongTimer),
  },
});

const subscribe = (operation: RequestParameters, variables: Variables) => {
  return Observable.create((sink) => {
    invariant(operation.text);

    return subscriptionClient.subscribe(
      {
        operationName: operation.name,
        query: operation.text,
        variables,
      },
      sink,
    );
  });
};

// Relay files a record under its bare id by default. DAM's and JOYSOUND's
// catalog ids are both plain numbers, so an artist in one and a song in the
// other can share one and overwrite each other. The type keeps them apart.
export function recordId(typename: string, id: string): string {
  return `${typename}:${id}`;
}

// Relay only collects garbage when a query that was on screen goes away, and a
// mutation's or subscription's payload is never on screen. The playback clock
// and the sung-pitch trail are nothing but those: an hour of them grew a phone
// by 68MB, and the TV never releases a query at all.
const STORE_GC_INTERVAL_MS = 60 * 1000;
const store = new Store(new RecordSource());
setInterval(() => store.scheduleGC(), STORE_GC_INTERVAL_MS);

const environment = new Environment({
  getDataID: (fieldValue: { id?: string }, typename: string) =>
    fieldValue.id === undefined || fieldValue.id === null
      ? null
      : recordId(typename, fieldValue.id),
  // @ts-ignore: the relay type stubs are pitifully broken
  network: Network.create(fetchQuery, subscribe),
  store,
});

export default environment;
