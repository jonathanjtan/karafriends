import React, { useRef } from "react";
import { useNavigate, useParams } from "react-router";

import Button from "../components/Button";
import NiconicoInfo from "../components/NiconicoInfo";
import SearchFormWrapper from "../components/SearchFormWrapper";

function getVideoId(videoQuery: string): string | null {
  const trimmed = videoQuery.trim();
  // Phones copy links with a space after them, or without the scheme.
  const link =
    trimmed.includes("/") && !trimmed.includes("://")
      ? `https://${trimmed}`
      : trimmed;
  try {
    const url = new URL(link);
    return url.pathname.split("/").filter(Boolean).slice(-1)[0] ?? "";
  } catch (e) {
    if (e instanceof Error && e.name !== "TypeError") {
      throw e;
    }
  }
  return trimmed;
}

type NiconicoParams = {
  videoId: string;
};

const NiconicoPage = () => {
  const navigate = useNavigate();
  const { videoId = "" } = useParams<NiconicoParams>();
  const inputRef = useRef<HTMLInputElement>(null);

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputRef.current) return;
    const newVideoId = getVideoId(inputRef.current.value);
    if (newVideoId !== null) {
      navigate(`/search/niconico/${encodeURIComponent(newVideoId)}`, {
        replace: true,
      });
    }
  };

  return (
    <SearchFormWrapper>
      <h2>Add Niconico video</h2>
      <form onSubmit={onSubmit}>
        <input
          ref={inputRef}
          placeholder="Niconico video URL or ID"
          aria-label="Niconico video URL or ID"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          defaultValue={videoId}
        />
        <Button type="submit">Get Video Info</Button>
      </form>
      {videoId !== "" && <NiconicoInfo videoId={videoId} />}
    </SearchFormWrapper>
  );
};

export default NiconicoPage;
