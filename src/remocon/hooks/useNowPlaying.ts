import { useEffect, useState } from "react";
import { fetchQuery, graphql, requestSubscription } from "react-relay";

import environment, {
  WS_RECONNECTED_EVENT,
} from "../../common/graphqlEnvironment";
import fetchQueryWithRetry from "../../common/hooks/fetchQueryWithRetry";
import { queueItemKey } from "../../common/telopLayout";
import {
  useNowPlayingQuery,
  useNowPlayingQuery$data,
} from "./__generated__/useNowPlayingQuery.graphql";

import {
  useNowPlayingSubscription,
  useNowPlayingSubscription$data,
} from "./__generated__/useNowPlayingSubscription.graphql";

const nowPlayingQuery = graphql`
  query useNowPlayingQuery {
    currentSong {
      ... on YoutubeQueueItem {
        __typename
        songId
        name
        nameYomi
        artistName
        artistNameYomi
        playtime
        timestamp
        userIdentity {
          deviceId
          nickname
          profilePictureUrl
          profilePictureFrame
          personId
        }
        hasAdhocLyrics
        adhocLyrics
      }

      ... on QueueItemInterface {
        __typename
        songId
        name
        nameYomi
        artistName
        artistNameYomi
        playtime
        timestamp
        userIdentity {
          deviceId
          nickname
          profilePictureUrl
          profilePictureFrame
          personId
        }
      }

      ... on JoysoundQueueItem {
        youtubeVideoId
      }
    }
  }
`;

const nowPlayingSubscription = graphql`
  subscription useNowPlayingSubscription {
    currentSongChanged {
      ... on YoutubeQueueItem {
        __typename
        songId
        name
        nameYomi
        artistName
        artistNameYomi
        playtime
        timestamp
        userIdentity {
          deviceId
          nickname
          profilePictureUrl
          profilePictureFrame
          personId
        }
        hasAdhocLyrics
        adhocLyrics
      }

      ... on QueueItemInterface {
        __typename
        songId
        name
        nameYomi
        artistName
        artistNameYomi
        playtime
        timestamp
        userIdentity {
          deviceId
          nickname
          profilePictureUrl
          profilePictureFrame
          personId
        }
      }

      ... on JoysoundQueueItem {
        youtubeVideoId
      }
    }
  }
`;

// Null when there is no current song, or it isn't known yet.
export function nowPlayingKey(
  currentSong: useNowPlayingQuery$data["currentSong"] | undefined,
): string | null {
  return currentSong?.songId !== undefined &&
    currentSong.timestamp !== undefined
    ? queueItemKey({
        songId: currentSong.songId,
        timestamp: currentSong.timestamp,
      })
    : null;
}

export default function useNowPlaying() {
  const [currentSong, setCurrentSong] = useState<
    useNowPlayingSubscription$data["currentSongChanged"] | undefined
  >(undefined);

  useEffect(() => {
    function handleVisibilityChange() {
      if (document.hidden) {
        return;
      }

      fetchQuery<useNowPlayingQuery>(
        environment,
        nowPlayingQuery,
        {},
      ).subscribe({
        next: (response: useNowPlayingQuery$data) =>
          setCurrentSong(response.currentSong),
      });
    }

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener(WS_RECONNECTED_EVENT, handleVisibilityChange);

    const initialQuery = fetchQueryWithRetry<useNowPlayingQuery>(
      environment,
      nowPlayingQuery,
      {},
      (response) => setCurrentSong(response.currentSong),
    );

    const subscription = requestSubscription<useNowPlayingSubscription>(
      environment,
      {
        subscription: nowPlayingSubscription,
        variables: {},
        onNext: (response) =>
          setCurrentSong(response?.currentSongChanged || null),
      },
    );

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener(WS_RECONNECTED_EVENT, handleVisibilityChange);
      initialQuery.unsubscribe();
      subscription.dispose();
    };
  }, []);

  return currentSong;
}
