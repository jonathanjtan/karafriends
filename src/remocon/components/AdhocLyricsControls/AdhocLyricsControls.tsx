import React, { useEffect, useRef, useState } from "react";
import { graphql, useMutation } from "react-relay";

import { useNavigate } from "react-router";

import usePlaybackState from "../../../common/hooks/usePlaybackState";
import useNowPlaying, { nowPlayingKey } from "../../hooks/useNowPlaying";
import useUserIdentity from "../../hooks/useUserIdentity";
import { isYouTubeVideoWithLyricsPlaying } from "../../pages/YouTubePage";

import Loader from "../Loader";
import * as styles from "./AdhocLyricsControls.module.scss";
import LyricsController from "./LyricsController";
import LyricsPicker from "./LyricsPicker";
import { AdhocLyricsControlsPushLyricsMutation } from "./__generated__/AdhocLyricsControlsPushLyricsMutation.graphql";

const adhocLyricsControlsPushLyricsMutation = graphql`
  mutation AdhocLyricsControlsPushLyricsMutation(
    $lyric: String!
    $lyricIndex: Int!
    $songKey: String
  ) {
    pushAdhocLyrics(
      input: { lyric: $lyric, lyricIndex: $lyricIndex, songKey: $songKey }
    )
  }
`;

type Props = {
  id: string;
};

const AdhocLyricsControls = ({ id }: Props) => {
  const navigate = useNavigate();
  const { nickname } = useUserIdentity();
  const currentSong = useNowPlaying();

  const adhocLyrics = isYouTubeVideoWithLyricsPlaying(currentSong, id, nickname)
    ? currentSong?.adhocLyrics
    : null;
  const noLyrics = currentSong !== undefined && !adhocLyrics?.length;

  // Navigating away belongs in an effect rather than directly in the render
  // body, which would update the router while this component is rendering.
  useEffect(() => {
    if (noLyrics) navigate("/", { replace: true });
  }, [noLyrics, navigate]);

  if (currentSong === undefined) return <Loader />;

  if (!adhocLyrics?.length) {
    return (
      <div className={styles.noLyrics}>
        Cannot find lyrics for the song with ID: {id}
      </div>
    );
  }

  // Keyed by song, so the same video queued twice in a row starts at its first
  // line again.
  const songKey = nowPlayingKey(currentSong);
  return (
    <LyricsSender key={songKey} songKey={songKey} adhocLyrics={adhocLyrics} />
  );
};

type LyricsSenderProps = {
  songKey: string | null;
  adhocLyrics: readonly string[];
};

const LyricsSender = ({ songKey, adhocLyrics }: LyricsSenderProps) => {
  const [selectedIndex, _setSelectedIndex] = useState<number>(0);
  const indexRef = useRef(selectedIndex);
  const setSelectedIndex = (index: number) => {
    indexRef.current = index;
    _setSelectedIndex(index);
  };

  const [pushLyrics] = useMutation<AdhocLyricsControlsPushLyricsMutation>(
    adhocLyricsControlsPushLyricsMutation,
  );

  const { playbackState } = usePlaybackState();
  useEffect(() => {
    if (playbackState === "RESTARTING") setSelectedIndex(0);
  }, [playbackState]);

  const onSendLine = () => {
    const index = indexRef.current;
    // One past the end once the last line has been sent.
    if (index >= adhocLyrics.length) return;
    pushLyrics({
      variables: {
        lyric: adhocLyrics[index],
        lyricIndex: index,
        songKey,
      },
    });
    setSelectedIndex(index + 1);
  };

  return (
    <div className={styles.container}>
      <div className={styles.picker}>
        <LyricsPicker
          lyrics={adhocLyrics}
          selectedIndex={selectedIndex}
          onSelectLine={setSelectedIndex}
        />
      </div>
      <LyricsController onSendLine={onSendLine} />
    </div>
  );
};

export default AdhocLyricsControls;
