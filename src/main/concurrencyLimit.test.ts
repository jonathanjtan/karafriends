import { strict as assert } from "assert";
// Only importable with the prefix, which this tslint does not know.
import { test } from "node:test"; // tslint:disable-line:no-implicit-dependencies

import concurrencyLimit from "./concurrencyLimit.ts";

test("runs every task, never more than the limit at once", async () => {
  const limit = concurrencyLimit(3);
  let running = 0;
  let peak = 0;

  const task = async (i: number) => {
    peak = Math.max(peak, ++running);
    await new Promise((resolve) => setTimeout(resolve, 1));
    running--;
    if (i % 4 === 0) throw new Error(`task ${i}`);
    return i;
  };
  const runAll = () =>
    Promise.allSettled(
      Array.from({ length: 10 }, (_, i) => limit(() => task(i))),
    );

  // Twice: a place a failed task never gave back would stall the second round.
  for (const settled of [await runAll(), await runAll()]) {
    assert.deepEqual(
      settled.map((s) => (s.status === "fulfilled" ? s.value : "failed")),
      ["failed", 1, 2, 3, "failed", 5, 6, 7, "failed", 9],
    );
  }
  assert.equal(peak, 3);
});
