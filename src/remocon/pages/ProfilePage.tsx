import React, { useEffect, useRef, useState } from "react";
import { fetchQuery, graphql, useMutation } from "react-relay";

import environment from "../../common/graphqlEnvironment";
import { cyrb53 } from "../../common/hash";
import accessibleClick from "../components/accessibleClick";
import Button from "../components/Button";
import PmdPortraitPicker from "../components/PmdPortraitPicker";
import VocalRangeCard from "../components/VocalRangeCard";
import useUserIdentity, {
  adoptPerson,
  setNickname,
  setProfilePictureFrame,
  setProfilePictureUrl,
} from "../hooks/useUserIdentity";
import * as styles from "./ProfilePage.module.scss";
import { ProfilePagePersonByDeviceQuery } from "./__generated__/ProfilePagePersonByDeviceQuery.graphql";
import { ProfilePageUpdateUserIdentityMutation } from "./__generated__/ProfilePageUpdateUserIdentityMutation.graphql";

// Rewrites the identity on this device's already-queued songs so profile
// edits show up in the queue immediately instead of only on future queues.
const updateUserIdentityMutation = graphql`
  mutation ProfilePageUpdateUserIdentityMutation(
    $identity: UserIdentityInput!
  ) {
    updateUserIdentity(identity: $identity)
  }
`;

const personByDeviceQuery = graphql`
  query ProfilePagePersonByDeviceQuery($deviceId: String!) {
    personByDevice(deviceId: $deviceId) {
      personId
      displayName
      profilePictureUrl
      profilePictureFrame
    }
  }
`;

const ProfilePage = () => {
  const identity = useUserIdentity();
  // null = untouched; the input shows the stored nickname until edited.
  const [nicknameDraft, setNicknameDraft] = useState<string | null>(null);
  const [commitIdentityUpdate] =
    useMutation<ProfilePageUpdateUserIdentityMutation>(
      updateUserIdentityMutation,
    );

  // Set by the edit handlers below. An identity this phone merely has stored
  // must never be pushed: the same person's other phone may have changed it
  // since, and pushing would undo that for everyone.
  const hasEdits = useRef(false);
  const hasUnsentEdits = useRef(false);
  const edit = (change: () => void) => {
    hasEdits.current = true;
    hasUnsentEdits.current = true;
    change();
  };

  // Start from the server's copy for the same reason. An edit sends the whole
  // identity, stale parts included.
  useEffect(() => {
    const subscription = fetchQuery<ProfilePagePersonByDeviceQuery>(
      environment,
      personByDeviceQuery,
      { deviceId: identity.deviceId },
    ).subscribe({
      next: (response) => {
        if (response.personByDevice && !hasEdits.current) {
          adoptPerson(response.personByDevice);
        }
      },
      error: (error: Error) =>
        console.error("Failed to refresh the profile:", error),
    });
    return () => subscription.unsubscribe();
  }, []);

  // Push every edit to the server so already-queued songs pick it up.
  useEffect(() => {
    if (!hasUnsentEdits.current) return;
    hasUnsentEdits.current = false;
    commitIdentityUpdate({
      variables: {
        identity: {
          deviceId: identity.deviceId,
          nickname: identity.nickname,
          profilePictureUrl: identity.profilePictureUrl,
          profilePictureFrame: identity.profilePictureFrame,
          // Carries the edit through to the registry, so a rename here
          // outlives this device's localStorage.
          personId: identity.personId,
        },
      },
    });
  }, [identity]);

  const displayedNickname = nicknameDraft ?? identity.nickname;
  const trimmedDraft = (nicknameDraft ?? "").trim();
  const canSaveNickname =
    nicknameDraft !== null &&
    trimmedDraft.length > 0 &&
    trimmedDraft !== identity.nickname;

  const saveNickname = () => {
    if (!canSaveNickname) return;
    edit(() => setNickname(trimmedDraft));
    setNicknameDraft(null);
  };

  const nicknameHash = cyrb53(identity.nickname);
  const badgeBgColor = `hsl(${(nicknameHash % 180) + 180}, 50%, 50%)`;

  return (
    <div className={styles.profilePage}>
      <h2>Profile</h2>
      <div className={styles.currentProfile}>
        {identity.profilePictureUrl ? (
          <img
            className={`${styles.framedAvatar}${
              identity.profilePictureFrame === "female"
                ? ` ${styles.framedAvatarFemale}`
                : ""
            }`}
            src={identity.profilePictureUrl}
            alt=""
          />
        ) : (
          <div
            className={styles.badge}
            style={{ backgroundColor: badgeBgColor }}
          >
            {Array.from(identity.nickname)[0]}
          </div>
        )}
        <span>{identity.nickname}</span>
      </div>

      <h3>Your range</h3>
      <VocalRangeCard />

      <h3>Nickname</h3>
      <form
        className={styles.nicknameForm}
        onSubmit={(e) => {
          e.preventDefault();
          saveNickname();
        }}
      >
        <input
          aria-label="Nickname"
          value={displayedNickname}
          onChange={(e) => setNicknameDraft(e.target.value)}
        />
        <Button type="submit" disabled={!canSaveNickname}>
          Save
        </Button>
      </form>

      <h3>Avatar</h3>
      {identity.profilePictureUrl && (
        <Button onClick={() => edit(() => setProfilePictureUrl(null))}>
          Remove avatar
        </Button>
      )}
      {/* Frame color sits above the picker. Below it, the full dex grid
          pushes it thousands of pixels off-screen. It's always shown (not
          only once an avatar exists) so it doesn't pop in mid-page; with no
          avatar the frames are just empty. */}
      <h4 className={styles.collectionName}>Frame Color</h4>
      <div className={styles.frameChoices}>
        {(["male", "female"] as const).map((frame) => {
          const framedAvatarClassName = `${styles.framedAvatar}${
            frame === "female" ? ` ${styles.framedAvatarFemale}` : ""
          }`;
          return (
            <div
              key={frame}
              className={`${styles.frameChoice}${
                identity.profilePictureFrame === frame
                  ? ` ${styles.frameChoiceSelected}`
                  : ""
              }`}
              {...accessibleClick(() =>
                edit(() => setProfilePictureFrame(frame)),
              )}
              aria-pressed={identity.profilePictureFrame === frame}
            >
              {identity.profilePictureUrl ? (
                <img
                  className={framedAvatarClassName}
                  src={identity.profilePictureUrl}
                  alt=""
                />
              ) : (
                <div className={framedAvatarClassName} />
              )}
              <span>{frame === "male" ? "Blue" : "Pink"}</span>
            </div>
          );
        })}
      </div>
      <h4 className={styles.collectionName}>Pokémon Mystery Dungeon</h4>
      <PmdPortraitPicker
        selectedUrl={identity.profilePictureUrl}
        onSelect={(url) => edit(() => setProfilePictureUrl(url))}
      />
    </div>
  );
};

export default ProfilePage;
