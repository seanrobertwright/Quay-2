import { test } from "node:test";
import assert from "node:assert/strict";
import {
  epochMsFromLocalParts,
  formatLocalDateTimeInput,
  formatUtcDateTime,
  formatUtcTimestamp,
  formatLargestUnit,
  formatRunClock,
  formatShortClock,
  formatTimeAgo,
  formatTimeWaited,
  startOfLocalDay,
  localPartsOf,
  localTimeZoneName,
  parseUtcTimestamp,
  wallClockPartsOf,
  daysBetweenDateStamps,
  isDateStamp,
  isoDigits,
  isoWeekOf,
  parseDateStamp,
} from "./dates.ts";

test("a UTC timestamp reads as its moment, with or without fractional seconds", () => {
  assert.equal(parseUtcTimestamp("2026-10-21T19:03:04.123Z"), Date.UTC(2026, 9, 21, 19, 3, 4, 123));
  assert.equal(parseUtcTimestamp("2026-10-21T19:03:04Z"), Date.UTC(2026, 9, 21, 19, 3, 4));
  assert.equal(parseUtcTimestamp("2026-10-21T19:03:04.1234567Z"), Date.UTC(2026, 9, 21, 19, 3, 4, 123));
});

test("a timestamp with no zone, another zone or an impossible date or time is not read", () => {
  for (const text of ["2026-10-21T19:03:04", "2026-10-21T19:03:04+02:00", "2026-02-30T00:00:00Z", "2026-10-21T24:00:00Z", "2026-10-21", ""]) {
    assert.equal(parseUtcTimestamp(text), null, text);
  }
});

// The local-zone helpers read the process's zone, so these tests fix it. New York skips
// 02:00 to 03:00 on 2026-03-08 and repeats 01:00 to 02:00 on 2026-11-01.
test("local parts build the moment they name in the local zone", () => {
  process.env.TZ = "America/New_York";
  assert.equal(epochMsFromLocalParts({ year: 2026, month: 10, day: 21, hour: 14, minute: 6 }), Date.UTC(2026, 9, 21, 18, 6));
  assert.equal(epochMsFromLocalParts({ year: 2026, month: 1, day: 5, hour: 0, minute: 0 }), Date.UTC(2026, 0, 5, 5, 0));
  const ancient = epochMsFromLocalParts({ year: 50, month: 6, day: 1, hour: 12, minute: 0 });
  assert.notEqual(ancient, null);
  assert.equal(localPartsOf(ancient!).year, 50, "a two-digit year isn't read as 19xx");
});

test("parts that name no day, or a time the zone skips, build nothing", () => {
  process.env.TZ = "America/New_York";
  const at = (year: number, month: number, day: number, hour = 0, minute = 0) =>
    epochMsFromLocalParts({ year, month, day, hour, minute });
  assert.equal(at(2026, 2, 30), null);
  assert.equal(at(2026, 13, 1), null);
  assert.equal(at(2026, 1, 1, 24), null);
  assert.equal(at(2026, 1, 1, 0, 60), null);
  assert.equal(at(2026, 1, 1.5), null);
  assert.equal(at(Number.NaN, 1, 1), null);
  assert.equal(at(0, 1, 1), null);
  assert.equal(at(2026, 3, 8, 2, 30), null, "skipped when clocks go forward");
  assert.equal(at(2026, 11, 1, 1, 30), Date.UTC(2026, 10, 1, 5, 30), "the earlier of a repeated time");
});

test("a moment shows as local input text and as UTC", () => {
  process.env.TZ = "America/New_York";
  const ms = Date.UTC(2026, 9, 21, 18, 6, 59);
  assert.equal(formatLocalDateTimeInput(ms), "2026-10-21T14:06");
  assert.equal(formatUtcDateTime(ms), "2026-10-21 18:06 UTC");
  assert.deepEqual(wallClockPartsOf(Date.UTC(2026, 9, 21, 14, 6)), { year: 2026, month: 10, day: 21, hour: 14, minute: 6 });
  assert.equal(localTimeZoneName(), "America/New_York");
});

test("a moment writes as the UTC timestamp GitHub takes, and its local day starts at local midnight", () => {
  process.env.TZ = "America/New_York";
  const ms = Date.UTC(2026, 10, 15, 3, 4, 5, 678);
  assert.equal(formatUtcTimestamp(ms), "2026-11-15T03:04:05Z");
  // 03:04 UTC on the 15th is 22:04 on the 14th in New York, whose midnight is 05:00 UTC.
  assert.equal(startOfLocalDay(ms), Date.UTC(2026, 10, 14, 5, 0));
});

test("a time waited reads in whole minutes, then hours and minutes, then days", () => {
  const MINUTE = 60_000;
  const cases: [number, string][] = [
    [0, "just now"],
    [MINUTE - 1, "just now"],
    [MINUTE, "1 min"],
    [12 * MINUTE + 59_000, "12 min"],
    [60 * MINUTE, "1 h"],
    [99 * MINUTE, "1 h 39 min"],
    [24 * 60 * MINUTE, "1 d"],
    [51 * 60 * MINUTE, "2 d 3 h"],
    // The clock was set back
    [-5 * MINUTE, "just now"],
    [NaN, "just now"],
  ];
  for (const [waited, said] of cases) assert.equal(formatTimeWaited(1_000_000, 1_000_000 + waited), said);
});

test("formatTimeAgo reads the time waited as ago, except one that is just now", () => {
  const cases: [number, string][] = [
    [0, "just now"],
    [59_999, "just now"],
    [60_000, "1 min ago"],
    [99 * 60_000, "1 h 39 min ago"],
    [-60_000, "just now"],
  ];
  for (const [ago, said] of cases) assert.equal(formatTimeAgo(1_000_000, 1_000_000 + ago), said);
});

test("formatLargestUnit reads a duration as its largest whole unit, and never less than none", () => {
  const cases: [number, string][] = [
    [0, "0m"],
    [59_999, "0m"],
    [5 * 60_000, "5m"],
    [3 * 3_600_000 + 59 * 60_000, "3h"],
    [2 * 86_400_000 + 5 * 3_600_000, "2d"],
    [-5_000, "0m"],
    [Number.NaN, "0m"],
  ];
  for (const [ms, said] of cases) assert.equal(formatLargestUnit(ms), said);
});

test("formatRunClock reads minutes and seconds, with hours from the first, and never less than none", () => {
  const cases: [number, string][] = [
    [0, "00:00"],
    [999, "00:00"],
    [252_000, "04:12"],
    [3_599_000, "59:59"],
    [3_852_000, "1:04:12"],
    [108_000_000, "30:00:00"],
    [-5_000, "00:00"],
    [Number.NaN, "00:00"],
  ];
  for (const [ms, said] of cases) assert.equal(formatRunClock(ms), said);
});

test("a date stamp is a calendar date of any year from 1 to 9999", () => {
  for (const text of ["2026-10-21", "2024-02-29", "0002-10-21", "0099-12-31", "9999-12-31"]) assert.equal(isDateStamp(text), true, text);
  for (const text of ["0000-01-01", "2026-02-30", "2025-02-29", "2026-13-01", "2026-00-10", "2026-1-1", "2026-10-21T00:00", ""]) assert.equal(isDateStamp(text), false, text);
});

test("the days between two date stamps are counted across years, the first hundred among them", () => {
  assert.equal(daysBetweenDateStamps("2026-10-21", "2026-10-28"), 7);
  assert.equal(daysBetweenDateStamps("2024-03-01", "2024-02-28"), -2);
  assert.equal(daysBetweenDateStamps("0099-12-31", "0100-01-01"), 1);
  assert.throws(() => daysBetweenDateStamps("2026-02-30", "2026-03-01"), /"2026-02-30" is not a date/);
});

test("isoDigits reads the digits of an ISO 8601 date, time, or both as they are written, and of no other text", () => {
  const cases: [string, ReturnType<typeof isoDigits>][] = [
    ["2026-10-21", { date: "2026-10-21", time: null, zone: "" }],
    ["0002-10-21", { date: "0002-10-21", time: null, zone: "" }],
    ["14:06", { date: null, time: "14:06", zone: "" }],
    ["14:06:11.5Z", { date: null, time: "14:06", zone: "Z" }],
    ["2026-10-21T14:06:11", { date: "2026-10-21", time: "14:06", zone: "" }],
    ["2026-10-21 14:06", { date: "2026-10-21", time: "14:06", zone: "" }],
    ["2026-10-21T23:59:59+02:00", { date: "2026-10-21", time: "23:59", zone: "+02:00" }],
    ["2026-10-21T14:06-0530", { date: "2026-10-21", time: "14:06", zone: "-05:30" }],
    ["2024-02-29", { date: "2024-02-29", time: null, zone: "" }],
  ];
  for (const [text, digits] of cases) assert.deepEqual(isoDigits(text), digits, text);
  const none = ["", "T", "2026-02-30", "2026-13-01", "0000-01-01", "2026-10-21T", "24:00", "14:60", "14:06:60", "2026-10-21T14:06+25:00", "2026-10-21Z", "tomorrow", " 14:06", "14:06\n", "12026-10-21"];
  for (const text of none) assert.equal(isoDigits(text), null, JSON.stringify(text));
});

test("parseDateStamp reads a date stamp as its UTC midnight, and no other text", () => {
  assert.equal(parseDateStamp("2026-12-06"), parseUtcTimestamp("2026-12-06T00:00:00Z"));
  assert.equal(parseDateStamp("1970-01-02"), 86_400_000);
  for (const text of ["2026-02-30", "2026-12-6", "2026-12-06T00:00:00Z", ""]) assert.equal(parseDateStamp(text), null, text);
});

test("isoWeekOf names the ISO week a moment falls in, in UTC, and the Monday it starts", () => {
  const at = (text: string) => parseUtcTimestamp(text) as number;
  assert.deepEqual(isoWeekOf(at("2026-12-06T23:59:59Z")), { week: "2026-W49", start: "2026-11-30" });
  assert.deepEqual(isoWeekOf(at("2026-11-30T00:00:00Z")), { week: "2026-W49", start: "2026-11-30" });
  assert.deepEqual(isoWeekOf(at("2027-01-01T12:00:00Z")), { week: "2026-W53", start: "2026-12-28" });
  assert.deepEqual(isoWeekOf(at("2021-01-03T12:00:00Z")), { week: "2020-W53", start: "2020-12-28" });
  assert.deepEqual(isoWeekOf(at("2024-12-30T00:00:00Z")), { week: "2025-W01", start: "2024-12-30" });
  assert.deepEqual(isoWeekOf(at("1970-01-01T00:00:00Z")), { week: "1970-W01", start: "1969-12-29" });
});

test("formatShortClock gives the local clock time to the minute, with no seconds", () => {
  const ms = epochMsFromLocalParts({ year: 2026, month: 12, day: 8, hour: 14, minute: 7 });
  assert.ok(ms !== null);
  const text = formatShortClock(ms);
  assert.match(text, /\b(2|14):07\b/);
  assert.doesNotMatch(text, /:\d\d:\d\d/);
});
