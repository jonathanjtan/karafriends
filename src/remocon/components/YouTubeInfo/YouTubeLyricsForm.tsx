import React from "react";

import * as styles from "./YouTubeInfo.module.scss";
import { YouTubeInfoVideoInfoQuery$data } from "./__generated__/YouTubeInfoVideoInfoQuery.graphql";

interface Props {
  videoInfo: YouTubeInfoVideoInfoQuery$data["youtubeVideoInfo"];
  onSelectCaption: (language: string | undefined) => void;
  onAdhocLyricsChanged: (lyrics: string | null) => void;
}

const YouTubeLyricsForm = ({
  videoInfo,
  onSelectCaption,
  onAdhocLyricsChanged,
}: Props) => {
  if (videoInfo.__typename !== "YoutubeVideoInfo") return null;

  return (
    <div className={styles.lyricsForm}>
      <h3>Lyrics</h3>
      <h4>From captions</h4>
      <select
        aria-label="Captions"
        defaultValue={undefined}
        onChange={(e) => onSelectCaption(e.target.value)}
      >
        {/* Without a value the option's value is its label, "None". */}
        <option value="">None</option>
        {videoInfo.captionLanguages.map(({ code, name }) => (
          <option key={code} value={code}>
            {name}
          </option>
        ))}
      </select>
      <h4>Adhoc Lyrics</h4>
      <textarea
        aria-label="Adhoc lyrics"
        onChange={(e) => onAdhocLyricsChanged(e.target.value.trim() || null)}
        placeholder={
          "Paste lyrics here.\n" +
          "Navigate back to this screen when your song is playing by tapping your song on the control bar.\n" +
          "Lyrics can be added line by line onto the screen while the song is playing."
        }
      />
    </div>
  );
};

export default YouTubeLyricsForm;
