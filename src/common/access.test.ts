import { strict as assert } from "assert";
// Only importable with the prefix, which this tslint does not know.
import { test } from "node:test"; // tslint:disable-line:no-implicit-dependencies

import {
  asIdentity,
  canChange,
  findAccount,
  isAdmin,
  ownsSong,
} from "./access.ts";

const phone = { deviceId: "phone", nickname: "Aki", personId: "p1" };
const account = {
  personId: "p1",
  displayName: "Aki",
  deviceIds: ["phone", "laptop"],
};
const nobody = { adminNicks: [], adminDeviceIds: [], supervisedMode: false };

test("counts an admin by name or device, of the phone or the account", () => {
  assert.equal(isAdmin(nobody, phone, account), false);
  for (const config of [
    { ...nobody, adminNicks: ["Aki"] },
    { ...nobody, adminDeviceIds: ["phone"] },
  ]) {
    assert.ok(isAdmin(config, phone, account));
    assert.ok(isAdmin(config, phone, null));
  }
  const renamed = { ...account, displayName: "Host" };
  assert.ok(isAdmin({ ...nobody, adminNicks: ["Host"] }, phone, renamed));
  assert.ok(isAdmin({ ...nobody, adminDeviceIds: ["laptop"] }, phone, account));
  assert.equal(
    isAdmin({ ...nobody, adminDeviceIds: ["laptop"] }, phone, null),
    false,
  );
});

test("tells whose song it is by the account", () => {
  const owner = { deviceId: "phone", nickname: "Aki", personId: "p1" };
  assert.ok(ownsSong(owner, phone, account));
  assert.ok(ownsSong({ ...owner, deviceId: "x", nickname: "x" }, phone, null));
  // The same name, or a phone that changed hands.
  assert.equal(ownsSong({ ...owner, personId: "p2" }, phone, account), false);
});

test("falls back to name and device for a song without an account", () => {
  const song = { deviceId: "other", nickname: "Bo" };
  assert.equal(ownsSong(song, phone, account), false);
  assert.ok(ownsSong({ ...song, nickname: "Aki" }, phone, account));
  assert.ok(ownsSong({ ...song, deviceId: "phone" }, phone, null));
  assert.ok(ownsSong({ ...song, deviceId: "laptop" }, phone, account));
});

test("finds an account by its id before its devices", () => {
  const other = { personId: "p2", displayName: "Bo", deviceIds: ["tablet"] };
  const accounts = [other, account];
  assert.equal(findAccount(accounts, phone), account);
  assert.equal(
    findAccount(accounts, { ...phone, deviceId: "tablet" }),
    account,
  );
  assert.equal(findAccount(accounts, { ...phone, personId: null }), account);
  assert.equal(
    findAccount(accounts, { ...phone, personId: "gone", deviceId: "x" }),
    null,
  );
});

test("restricts nobody unless supervised mode is on", () => {
  const own = { deviceId: "phone", nickname: "Aki", personId: "p1" };
  const other = { deviceId: "other", nickname: "Bo", personId: "p2" };
  for (const owner of [undefined, null, own, other]) {
    assert.ok(canChange(nobody, phone, account, owner));
  }

  const supervised = { ...nobody, supervisedMode: true };
  assert.ok(canChange(supervised, phone, account, own));
  for (const owner of [undefined, null, other]) {
    assert.equal(canChange(supervised, phone, account, owner), false);
    const config = { ...supervised, adminNicks: ["Aki"] };
    assert.ok(canChange(config, phone, account, owner));
  }
});

test("takes only a usable identity from a request", () => {
  assert.equal(asIdentity(phone), phone);
  for (const value of [undefined, null, "phone", {}, { deviceId: 1 }]) {
    assert.equal(asIdentity(value), null);
  }
});
