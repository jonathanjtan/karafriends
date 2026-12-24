import React, { useState } from "react";
import { useParams } from "react-router";

import DebouncedInput from "../components/DebouncedInput";
import SearchFormWrapper from "../components/SearchFormWrapper";
import { SearchSource } from "../components/SearchSourceFilter";
import SongSearchResults from "../components/SongSearchResults";

type SongSearchParams = {
  query: string;
};

interface Props {
  // The service-specific routes (/search/joysoundSong/…) still exist so old
  // links and the back button keep working; they land here with the catalog
  // preselected rather than on a separate single-service page.
  initialSource?: SearchSource | null;
  routeBase?: string;
}

function SongSearchPage({
  initialSource = null,
  routeBase = "/search/song",
}: Props) {
  const params = useParams<SongSearchParams>();
  const [query, setQuery] = useState<string | null>(params.query || null);

  return (
    <SearchFormWrapper>
      {/* Names both catalogs, because one search covers both. The YouTube
          tile next to it on the home grid searches something else entirely. */}
      <h2>Search JOYSOUND/DAM by song title</h2>
      <DebouncedInput
        period={500}
        aria-label="Song title"
        placeholder="Start typing..."
        onChange={(e) => {
          setQuery(e.target.value === "" ? null : e.target.value);
          history.replaceState(
            history.state,
            "",
            `#${routeBase}/${encodeURIComponent(e.target.value)}`,
          );
        }}
        defaultValue={params.query}
      />
      <SongSearchResults query={query} initialSource={initialSource} />
    </SearchFormWrapper>
  );
}

export default SongSearchPage;
