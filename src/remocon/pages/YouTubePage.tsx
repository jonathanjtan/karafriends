import { invariant } from "ts-invariant";

import React, { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router";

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
  nickname: string,
): boolean {
  if (!currentSong || currentSong.__typename !== "YoutubeQueueItem") {
    return false;
  }

  invariant(currentSong.hasAdhocLyrics !== undefined);

  return (
    currentSong.songId === videoId &&
    currentSong.userIdentity?.nickname === nickname &&
    currentSong.hasAdhocLyrics
  );
}

type YouTubeParams = {
  videoId: string;
};

const YouTubePage = () => {
  const navigate = useNavigate();
  const { nickname } = useUserIdentity();
  const currentSong = useNowPlaying();

  const params = useParams<YouTubeParams>();
  const location = useLocation();
  const inputRef = useRef<HTMLInputElement>(null);

  const [videoId, setVideoId] = useState<string>(params.videoId || "");

  // A row from the karaoke-channel search arrives with the song and artist
  // already parsed out of the video title, and those are what should land in
  // the queue: "Mr. Brightside" by "The Killers", not "The Killers - Mr.
  // Brightside (Karaoke Version)". Pasting a different URL into the form
  // below drops them: they described the video this page was opened with.
  const routedSong = location.state as {
    name?: string;
    artistName?: string;
  } | null;
  const [songOverride, setSongOverride] = useState<{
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
    if (newVideoId !== null) {
      setVideoId(newVideoId);
      setSongOverride(null);
      history.replaceState({}, "", `#/search/youtube/${newVideoId}`);
    } else {
      inputRef.current.setCustomValidity(NOT_A_VIDEO_MESSAGE);
      inputRef.current.reportValidity();
    }
  };

  useEffect(() => {
    if (
      isYouTubeVideoWithLyricsPlaying(
        currentSong,
        videoId || params.videoId || "",
        nickname,
      )
    ) {
      navigate(`/adhocLyrics/${videoId || params.videoId || ""}`);
    }
  }, [currentSong, videoId, params.videoId, nickname, navigate]);

  return (
    <SearchFormWrapper>
      <h2>Add YouTube video</h2>
      <form onSubmit={onSubmit}>
        <input
          ref={inputRef}
          placeholder="YouTube video URL or ID"
          onInput={(e) => e.currentTarget.setCustomValidity("")}
          defaultValue={videoId}
        />
        <Button type="submit">Get Video Info</Button>
      </form>
      {videoId !== "" && (
        // Keyed so lyrics and a caption picked for one video don't go with
        // the next one looked up.
        <YouTubeInfo
          key={videoId}
          videoId={videoId}
          songOverride={songOverride}
        />
      )}
    </SearchFormWrapper>
  );
};

export default withLoader(YouTubePage);
