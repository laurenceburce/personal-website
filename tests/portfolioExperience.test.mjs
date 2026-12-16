import assert from "node:assert/strict";
import test from "node:test";
import { timeline } from "../app/data/portfolio.js";
import formatDuration, { completedExperienceYears } from "../app/utils/formatDurationFromPeriod.js";

const jobs = (...periods) => periods.map(period => ({ period }));

test("the listed employers total 47 completed months in December 2026", () => {
  assert.equal(completedExperienceYears(timeline, new Date(2026, 11, 31)), 3);
  assert.equal(completedExperienceYears(timeline, new Date(2027, 0, 1)), 4);
});

test("an ongoing role adds a year only after the last month has ended", () => {
  const history = jobs("May 2025 - Present");
  assert.equal(completedExperienceYears(history, new Date(2026, 3, 30)), 0);
  assert.equal(completedExperienceYears(history, new Date(2026, 4, 1)), 1);
});

test("count past end months once and skip gaps, including between employers", () => {
  const history = jobs("Sept. 2024 – February 2025", "Jan 2020 - Jun 2020");
  assert.equal(completedExperienceYears(history, new Date(2026, 11, 1)), 1);
});

test("ignore duplicate, overlapping, malformed, reversed and future months", () => {
  const history = jobs(
    "Mar 2025 - Mar 2026", "Jan 2025 - Dec 2025", "Jan 2025 - Dec 2025",
    "Jan 2027 - Present", "Oct 2024 - Jan 2020", "Foo 2022 - Present", undefined
  );
  assert.equal(completedExperienceYears(history, new Date(2026, 11, 1)), 1);
});

test("existing role and education duration labels still describe elapsed time", () => {
  assert.equal(formatDuration("Aug 2017 - Feb 2022"), "4 years 6 months");
  assert.equal(formatDuration("March 2022 - March 2024"), "2 years");
  assert.equal(formatDuration("May 2025 - Present", new Date(2027, 0, 1)), "1 year 8 months");
  assert.equal(formatDuration("unknown"), "unknown");
});
