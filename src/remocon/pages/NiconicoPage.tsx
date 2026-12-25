import React, { useRef, useState } from "react";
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
  const [attempt, setAttempt] = useState(0);

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputRef.current) return;
    const newVideoId = getVideoId(inputRef.current.value);
    if (newVideoId === videoId) {
      // Navigating to the page that's already open wouldn't look the video up.
      setAttempt(attempt + 1);
    } else if (newVideoId !== null) {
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
      {videoId !== "" && <NiconicoInfo videoId={videoId} attempt={attempt} />}
    </SearchFormWrapper>
  );
};

export default NiconicoPage;
