import {
  AccessIdentity,
  canChange,
  findAccount,
  isAdmin,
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

  return {
    isAdmin: config !== undefined && isAdmin(config, identity, account),
    canChangeRoom: config === undefined || canChange(config, identity, account),
    canControlSong: (owner: AccessIdentity | null | undefined) =>
      config === undefined || canChange(config, identity, account, owner),
  };
}
