import classnames from "classnames";
import React from "react";
// tslint:disable-next-line:no-submodule-imports
import { MdPause, MdPlayArrow, MdReplay, MdSkipNext } from "react-icons/md";
import { graphql, useMutation } from "react-relay";

import useGuideMelodyVolume from "../../../common/hooks/useGuideMelodyVolume";
import usePlaybackState from "../../../common/hooks/usePlaybackState";
import useConfig from "../../hooks/useConfig";
import useNowPlaying, { nowPlayingKey } from "../../hooks/useNowPlaying";
import useUserIdentity from "../../hooks/useUserIdentity";
import accessibleClick from "../accessibleClick";
import PitchControls from "../PitchControls/PitchControls";
import Slider from "../Slider";
import * as styles from "./PlaybackControls.module.scss";
import {
  PlaybackControlsMutation,
  PlaybackState,
} from "./__generated__/PlaybackControlsMutation.graphql";

const playbackControlsMutation = graphql`
  mutation PlaybackControlsMutation(
    $playbackState: PlaybackState!
    $songKey: String
  ) {
    setPlaybackState(playbackState: $playbackState, songKey: $songKey)
  }
`;

const PlaybackControls = () => {
  const { playbackState } = usePlaybackState();
  const { guideMelodyVolume, setGuideMelodyVolume } = useGuideMelodyVolume();
  const isPlaybackControllable = ["PLAYING", "PAUSED"].includes(playbackState);

  const config = useConfig();
  const currentSong = useNowPlaying();
  const identity = useUserIdentity();

  // The buttons follow what the server publishes, not the tap: it ignores one
  // that was meant for a song that is gone by now.
  const songKey = nowPlayingKey(currentSong);
  const [commit] = useMutation<PlaybackControlsMutation>(
    playbackControlsMutation,
  );
  const setPlaybackState = (nextPlaybackState: PlaybackState) =>
    commit({ variables: { playbackState: nextPlaybackState, songKey } });

  let isUserEntitled = true;
  if (config !== undefined && config.supervisedMode === true) {
    isUserEntitled =
      config.adminNicks.includes(identity.nickname) ||
      config.adminDeviceIds.includes(identity.deviceId) ||
      (currentSong !== undefined &&
        currentSong !== null &&
        currentSong.userIdentity !== undefined &&
        (currentSong.userIdentity.nickname === identity.nickname ||
          currentSong.userIdentity.deviceId === identity.deviceId));
  }

  const disabled = !isPlaybackControllable || !isUserEntitled;
  // Between songs, and during a break, there's nothing to pause or restart, but
  // a skip starts the next song right away.
  const skipDisabled =
    disabled && !(isUserEntitled && playbackState === "WAITING" && currentSong);

  return (
    <>
      {/* Unlike play/skip, the guide volume is persistent state that's fine
          to adjust while nothing is playing; only supervised mode gates it. */}
      <div
        className={classnames(styles.guideMelody, {
          [styles.disabled]: !isUserEntitled,
        })}
      >
        <span>Guide Melody</span>
        <Slider
          className={styles.guideMelodySlider}
          min={0}
          max={150}
          value={Math.round(guideMelodyVolume * 100)}
          onChange={(e) => setGuideMelodyVolume(Number(e.target.value) / 100)}
        />
        <span className={styles.guideMelodyValue}>
          {Math.round(guideMelodyVolume * 100)}%
        </span>
      </div>
      <div className={styles.controls}>
        <div
          className={classnames({ [styles.disabled]: disabled })}
          {...accessibleClick(() => setPlaybackState("RESTARTING"), {
            ariaLabel: "Restart song",
            disabled,
          })}
        >
          <MdReplay />
        </div>
        <div
          className={classnames(styles.playPause, {
            [styles.disabled]: disabled,
          })}
          {...accessibleClick(
            () =>
              setPlaybackState(
                playbackState === "PAUSED" ? "PLAYING" : "PAUSED",
              ),
            {
              ariaLabel: playbackState === "PLAYING" ? "Pause" : "Play",
              disabled,
            },
          )}
        >
          {playbackState === "PLAYING" ? <MdPause /> : <MdPlayArrow />}
        </div>
        <div
          className={classnames({ [styles.disabled]: skipDisabled })}
          {...accessibleClick(() => setPlaybackState("SKIPPING"), {
            ariaLabel: "Skip song",
            disabled: skipDisabled,
          })}
        >
          <MdSkipNext />
        </div>
      </div>
      <PitchControls disabled={disabled} />
    </>
  );
};

export default PlaybackControls;
