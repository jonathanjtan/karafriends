import { invariant } from "ts-invariant";

import React, { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router";

import { AccessIdentity, ownsSong } from "../../common/access";
import useNowPlaying from "../hooks/useNowPlaying";
import useUserIdentity from "../hooks/useUserIdentity";

import Button from "../components/Button";
import { withLoader } from "../components/Loader";
import SearchFormWrapper from "../components/SearchFormWrapper";
import YouTubeInfo from "../components/YouTubeInfo";

import { useNowPlayingQuery$data } from "../hooks/__generated__/useNowPlayingQuery.graphql";

const VIDEO_ID_RE = /^[\w-]{11}$/;

// Null for anything that isn't a video id or a link to one.
export function getVideoId(videoQuery: string): string | null {
  const trimmed = videoQuery.trim();
  if (VIDEO_ID_RE.test(trimmed)) return trimmed;

  let url: URL;
  try {
    // Phones copy links without the scheme often enough.
    url = new URL(
      /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`,
    );
  } catch {
    return null;
  }

  const videoId =
    url.hostname === "youtu.be"
      ? url.pathname.split("/")[1]
      : (url.searchParams.get("v") ??
        url.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)/)?.[1]);
  return videoId && VIDEO_ID_RE.test(videoId) ? videoId : null;
}

export const NOT_A_VIDEO_MESSAGE = "That isn't a YouTube link or video ID";

export function isYouTubeVideoWithLyricsPlaying(
  currentSong: useNowPlayingQuery$data["currentSong"] | null | undefined,
  videoId: string,
  identity: AccessIdentity,
): boolean {
  if (!currentSong || currentSong.__typename !== "YoutubeQueueItem") {
    return false;
  }

  invariant(currentSong.hasAdhocLyrics !== undefined);

  return (
    currentSong.songId === videoId &&
    !!currentSong.userIdentity &&
    ownsSong(currentSong.userIdentity, identity, null) &&
    currentSong.hasAdhocLyrics
  );
}

type YouTubeParams = {
  videoId: string;
};

const YouTubePage = () => {
  const navigate = useNavigate();
  const identity = useUserIdentity();
  const currentSong = useNowPlaying();

  const { videoId = "" } = useParams<YouTubeParams>();
  const location = useLocation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [attempt, setAttempt] = useState(0);

  // A row from the karaoke-channel search arrives with the song and artist
  // already parsed out of the video title, and those are what should land in
  // the queue: "Mr. Brightside" by "The Killers", not "The Killers - Mr.
  // Brightside (Karaoke Version)". Pasting a different URL into the form
  // below opens this page anew without them.
  const routedSong = location.state as {
    name?: string;
    artistName?: string;
  } | null;
  const [songOverride] = useState<{
    name: string;
    artistName: string;
  } | null>(
    routedSong?.name && routedSong?.artistName
      ? { name: routedSong.name, artistName: routedSong.artistName }
      : null,
  );

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputRef.current) return;
    const newVideoId = getVideoId(inputRef.current.value);
    if (newVideoId === videoId) {
      // Navigating to the page that's already open wouldn't look the video up.
      setAttempt(attempt + 1);
    } else if (newVideoId !== null) {
      navigate(`/search/youtube/${encodeURIComponent(newVideoId)}`, {
        replace: true,
      });
    } else {
      inputRef.current.setCustomValidity(NOT_A_VIDEO_MESSAGE);
      inputRef.current.reportValidity();
    }
  };

  useEffect(() => {
    if (isYouTubeVideoWithLyricsPlaying(currentSong, videoId, identity)) {
      navigate(`/adhocLyrics/${videoId}`, { replace: true });
    }
  }, [currentSong, videoId, identity, navigate]);

  return (
    <SearchFormWrapper>
      <h2>Add YouTube video</h2>
      <form onSubmit={onSubmit}>
        <input
          ref={inputRef}
          placeholder="YouTube video URL or ID"
          aria-label="YouTube video URL or ID"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          onInput={(e) => e.currentTarget.setCustomValidity("")}
          defaultValue={videoId}
        />
        <Button type="submit">Get Video Info</Button>
      </form>
      {videoId !== "" && (
        <YouTubeInfo
          videoId={videoId}
          songOverride={songOverride}
          attempt={attempt}
        />
      )}
    </SearchFormWrapper>
  );
};

export default withLoader(YouTubePage);
