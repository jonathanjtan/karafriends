import React, { Suspense } from "react";
import { graphql } from "react-relay";

import dayLabel from "../../../common/dayLabel";
import useNowPlaying, { nowPlayingKey } from "../../hooks/useNowPlaying";
import useRetryableLazyLoadQuery from "../../hooks/useRetryableLazyLoadQuery";
import useUserIdentity from "../../hooks/useUserIdentity";
import { QueryErrorBoundary } from "../Loader";
import * as styles from "./SongScores.module.scss";
import { SongScoresQuery } from "./__generated__/SongScoresQuery.graphql";

const songScoresQuery = graphql`
  query SongScoresQuery(
    $songType: String!
    $songId: String!
    $nickname: String!
    $personId: String
  ) {
    scoreHistory(
      songType: $songType
      songId: $songId
      nickname: $nickname
      personId: $personId
    ) {
      count
      best {
        display
        band
        timestamp
      }
      previous {
        display
        timestamp
      }
    }
  }
`;

// The letters worth showing every time the page is opened. A lower one shows
// as the number alone.
const SHOWN_BANDS = new Set(["SSS", "SS", "S", "A", "B"]);

interface Props {
  songType: "DamQueueItem" | "JoysoundQueueItem";
  songId: string;
}

// What whoever is holding the phone has scored on this song: their best, and
// their latest take when that is a different one. Only ever their own scores,
// and nothing at all until there is one.
const ScoresForSong = ({ songType, songId }: Props) => {
  const identity = useUserIdentity();
  const songKey = nowPlayingKey(useNowPlaying());
  const { scoreHistory } = useRetryableLazyLoadQuery<SongScoresQuery>(
    songScoresQuery,
    {
      songType,
      songId,
      nickname: identity.nickname,
      personId: identity.personId,
    },
    // A take is stored before the TV moves on to the next song, so asking again
    // then shows it on a page that was left open while singing.
    { fetchPolicy: "store-and-network", fetchKey: songKey ?? "" },
  );

  const { best, previous, count } = scoreHistory;
  if (!best || !previous) return null;

  return (
    <div className={styles.scores}>
      <div>
        {count === 1 ? "Your score" : "Your best"}{" "}
        <strong className={styles.best}>
          {best.display.toFixed(1)}
          {SHOWN_BANDS.has(best.band) ? ` ${best.band}` : ""}
        </strong>{" "}
        · {dayLabel(best.timestamp)}
      </div>
      {previous.timestamp === best.timestamp ? null : (
        <div>
          Last time {previous.display.toFixed(1)} ·{" "}
          {dayLabel(previous.timestamp)}
        </div>
      )}
    </div>
  );
};

// Loads, and fails, on its own, so the song page never waits for it.
const SongScores = (props: Props) => (
  <QueryErrorBoundary fallback={null} resetKeys={[props.songId]}>
    <Suspense fallback={null}>
      <ScoresForSong {...props} />
    </Suspense>
  </QueryErrorBoundary>
);

export default SongScores;
