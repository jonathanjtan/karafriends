import React, { useEffect, useState } from "react";
import { graphql, requestSubscription } from "react-relay";

import FadeIn from "react-fade-in";
import { withLoader } from "../common/components/Loader";
import environment from "../common/graphqlEnvironment";
import { AdhocLyricsCurrentLyricsSubscription$data } from "./__generated__/AdhocLyricsCurrentLyricsSubscription.graphql";

import "./AdhocLyrics.css";

const adhocLyricsCurrentLyricsSubscription = graphql`
  subscription AdhocLyricsCurrentLyricsSubscription {
    currentSongAdhocLyricsChanged {
      lyric
      lyricIndex
    }
  }
`;

const VISIBLE_LINES = 3;

function AdhocLyrics() {
  const [lyricLines, setLyricLines] = useState<
    AdhocLyricsCurrentLyricsSubscription$data["currentSongAdhocLyricsChanged"]
  >([]);

  useEffect(() => {
    const adhocLyricsSubscription = requestSubscription(environment, {
      subscription: adhocLyricsCurrentLyricsSubscription,
      variables: {},
      // @ts-ignore: @types/react-relay has unknown return type for onNext response
      onNext: (response: AdhocLyricsCurrentLyricsSubscription$data) =>
        setLyricLines(response.currentSongAdhocLyricsChanged),
    });

    return () => {
      adhocLyricsSubscription.dispose();
    };
  }, []);

  // The list holds every line sent since the song started, newest last, so a
  // line's index identifies it.
  return (
    <div className="lyrics-container">
      {lyricLines.map(({ lyric }, i) =>
        i < lyricLines.length - VISIBLE_LINES ? null : (
          <div className="entry-container" key={i}>
            {i === lyricLines.length - 1 ? <FadeIn>{lyric}</FadeIn> : lyric}
          </div>
        ),
      )}
    </div>
  );
}

export default withLoader(AdhocLyrics);
