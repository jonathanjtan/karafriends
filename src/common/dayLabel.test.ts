import { strict as assert } from "assert";
// Only importable with the prefix, which this tslint does not know.
import { test } from "node:test"; // tslint:disable-line:no-implicit-dependencies

import dayLabel from "./dayLabel.ts";

const at = (month: number, day: number, hour: number, minute = 0) =>
  new Date(2026, month - 1, day, hour, minute).getTime();

test("counts calendar days, not 24-hour blocks", () => {
  assert.equal(dayLabel(at(12, 26, 0, 5), at(12, 26, 23, 50)), "today");
  assert.equal(dayLabel(at(12, 25, 23, 50), at(12, 26, 0, 5)), "yesterday");
  assert.equal(dayLabel(at(12, 25, 1), at(12, 26, 23)), "yesterday");
  assert.equal(dayLabel(at(12, 24, 23), at(12, 26, 1)), "2 days ago");
});

test("counts whole days across a clock change", () => {
  // Midnight to midnight is 23 or 25 hours in a zone that changes its clocks.
  assert.equal(dayLabel(at(3, 7, 12), at(3, 9, 12)), "2 days ago");
  assert.equal(dayLabel(at(10, 31, 12), at(11, 2, 12)), "2 days ago");
});

test("switches to the date after a month", () => {
  const then = at(11, 26, 20);
  assert.equal(dayLabel(then, at(12, 25, 20)), "29 days ago");
  assert.equal(
    dayLabel(then, at(12, 26, 20)),
    new Date(then).toLocaleDateString(),
  );
});

test("a time slightly in the future is today", () => {
  assert.equal(dayLabel(at(12, 27, 0, 1), at(12, 26, 23, 59)), "today");
});
