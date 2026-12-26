// Who counts as an admin, and whose song is whose. The phone locks its controls
// by these rules and main applies the same ones, so both have to use this code.

export interface AccessConfig {
  adminNicks: ReadonlyArray<string>;
  adminDeviceIds: ReadonlyArray<string>;
  supervisedMode: boolean;
}

// What a phone says about itself, and what a queued song was stamped with.
export interface AccessIdentity {
  deviceId: string;
  nickname: string;
  personId?: string | null;
}

// For what comes in over the network.
export function asIdentity(value: any): AccessIdentity | null {
  return typeof value?.deviceId === "string" &&
    typeof value.nickname === "string"
    ? value
    : null;
}

// The registry's entry for a singer (Person).
export interface AccessAccount {
  personId: string;
  displayName: string;
  deviceIds: ReadonlyArray<string>;
}

export function findAccount<T extends AccessAccount>(
  accounts: ReadonlyArray<T>,
  identity: AccessIdentity,
): T | null {
  return (
    accounts.find((account) => account.personId === identity.personId) ??
    accounts.find((account) => account.deviceIds.includes(identity.deviceId)) ??
    null
  );
}

// `account` is null while the phone hasn't loaded it, or when it was deleted.
export function isAdmin(
  config: AccessConfig,
  identity: AccessIdentity,
  account: AccessAccount | null,
): boolean {
  return (
    config.adminNicks.some(
      (nick) => nick === identity.nickname || nick === account?.displayName,
    ) ||
    config.adminDeviceIds.some(
      (deviceId) =>
        deviceId === identity.deviceId || account?.deviceIds.includes(deviceId),
    )
  );
}

export function ownsSong(
  owner: AccessIdentity,
  identity: AccessIdentity,
  account: AccessAccount | null,
): boolean {
  const personId = account?.personId ?? identity.personId;
  if (owner.personId && personId) return owner.personId === personId;

  // A song queued before the registry existed carries no personId.
  return (
    owner.nickname === identity.nickname ||
    owner.deviceId === identity.deviceId ||
    !!account?.deviceIds.includes(owner.deviceId)
  );
}

// Supervised mode leaves the room's settings to the admins, and a song to them
// and whoever queued it. Leave `owner` out for the settings.
export function canChange(
  config: AccessConfig,
  identity: AccessIdentity,
  account: AccessAccount | null,
  owner?: AccessIdentity | null,
): boolean {
  return (
    !config.supervisedMode ||
    isAdmin(config, identity, account) ||
    (!!owner && ownsSong(owner, identity, account))
  );
}
