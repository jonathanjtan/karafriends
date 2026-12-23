import { strict as assert } from "assert";
// Only importable with the prefix, which this tslint does not know.
import { test } from "node:test"; // tslint:disable-line:no-implicit-dependencies

import memoizeWithFailureEviction from "./memoizeWithFailureEviction.ts";

test("shares one success and retries after a failure", async () => {
  let calls = 0;
  const login = memoizeWithFailureEviction(async () => {
    calls++;
    if (calls === 1) throw new Error("geo-blocked");
    return calls;
  });

  await assert.rejects(login());
  assert.equal(await login(), 2);
  assert.equal(await login(), 2);
});

test("resetIfOlderThan only drops a value past the age limit", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  let calls = 0;
  const login = memoizeWithFailureEviction(async () => ++calls);

  // Nothing cached: the next call logs in anyway, so there is nothing to renew.
  assert.equal(login.resetIfOlderThan(1000), false);

  assert.equal(await login(), 1);
  t.mock.timers.tick(999);
  assert.equal(login.resetIfOlderThan(1000), false);
  assert.equal(await login(), 1);

  t.mock.timers.tick(1);
  assert.equal(login.resetIfOlderThan(1000), true);
  assert.equal(await login(), 2);
  assert.equal(login.resetIfOlderThan(1000), false);
});
