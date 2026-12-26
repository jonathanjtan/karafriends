import {
  AccessIdentity,
  findAccount,
  isAdmin,
  ownsSong,
} from "../../common/access";
import useConfig from "./useConfig";
import usePeople from "./usePeople";
import useUserIdentity from "./useUserIdentity";

// What this phone may do. Nothing is locked until the config is here, since
// supervised mode is off unless someone turned it on.
export default function useAccess() {
  const config = useConfig();
  const people = usePeople();
  const identity = useUserIdentity();

  const account = findAccount(people ?? [], identity);
  const admin = config !== undefined && isAdmin(config, identity, account);
  const canChangeRoom = config === undefined || !config.supervisedMode || admin;

  return {
    isAdmin: admin,
    canChangeRoom,
    canControlSong: (owner: AccessIdentity | null | undefined) =>
      canChangeRoom || (!!owner && ownsSong(owner, identity, account)),
  };
}
