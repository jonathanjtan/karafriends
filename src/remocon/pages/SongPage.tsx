import React from "react";
import { graphql } from "react-relay";

import { Link, useParams } from "react-router";
import useRetryableLazyLoadQuery from "../hooks/useRetryableLazyLoadQuery";

import DamQueueButtons from "../components/DamQueueButtons";
import { withLoader } from "../components/Loader";
import SongLyrics from "../components/SongLyrics";
import SongScores from "../components/SongScores";
import { SongPageQuery } from "./__generated__/SongPageQuery.graphql";

const songPageQuery = graphql`
  query SongPageQuery($id: String!) {
    songById(id: $id) {
      id
      name
      nameYomi
      artistName
      artistNameYomi
      lyricsPreview
      vocalTypes
      tieUp
      playtime
    }
  }
`;

type RouteParams = {
  id: string;
};

const SongPage = () => {
  const params = useParams<RouteParams>();
  const data = useRetryableLazyLoadQuery<SongPageQuery>(songPageQuery, {
    id: params.id!,
  });
  const song = data.songById;

  return (
    <div>
      <h2 data-subject>{song.name}</h2>
      <Link to={`/search/artist/${encodeURIComponent(song.artistName)}`}>
        {song.artistName}
      </Link>
      {!!song.tieUp && <span> • {song.tieUp}</span>}
      <SongScores songType="DamQueueItem" songId={song.id} />
      <SongLyrics
        source="DAM"
        songId={song.id}
        lyricsPreview={song.lyricsPreview}
      />
      <DamQueueButtons song={song} />
    </div>
  );
};

export default withLoader(SongPage);
