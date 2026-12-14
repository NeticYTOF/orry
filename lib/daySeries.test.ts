const { test } = require("node:test");
const assert = require("node:assert/strict");
const { dayOf, dayStart, dailySeries } = require("./daySeries") as typeof import("./daySeries");

const CUTOFF = Date.parse("2026-12-10T12:00:00Z");
const NOW = Date.parse("2026-12-12T06:00:00Z");
const DAY = 86400000;

const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// The platform's own Asia/Kolkata calendar, used as an independent oracle for the offset
// arithmetic below: if Intl and dayOf ever disagree, the hand-rolled offset is wrong.
function intlIstDay(ms: number): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(ms));
  const pick = (type: string) => (parts.find((part) => part.type === type) || { value: "" }).value;
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

test("dayOf renders the IST calendar day, and the day turns at 18:30 UTC", () => {
  assert.equal(dayOf(Date.parse("2026-12-10T18:29:59Z")), "2026-12-10");
  assert.equal(dayOf(Date.parse("2026-12-10T18:30:00Z")), "2026-12-11");
  // Both of those instants are still the same UTC day, which is the whole point of the change.
  assert.equal(utcDay(Date.parse("2026-12-10T18:29:59Z")), "2026-12-10");
  assert.equal(utcDay(Date.parse("2026-12-10T18:30:00Z")), "2026-12-10");
});

test("dayOf agrees with Intl's Asia/Kolkata calendar across a year and densely across a boundary", () => {
  for (let ms = Date.parse("2026-01-01T00:00:00Z"); ms <= Date.parse("2027-01-01T00:00:00Z"); ms += 3600000) {
    assert.equal(dayOf(ms), intlIstDay(ms), `hourly sample at ${new Date(ms).toISOString()}`);
  }
  for (let ms = Date.parse("2026-12-10T18:00:00Z"); ms <= Date.parse("2026-12-11T19:00:00Z"); ms += 60000) {
    assert.equal(dayOf(ms), intlIstDay(ms), `per-minute sample at ${new Date(ms).toISOString()}`);
  }
});

test("dayStart is the instant the IST day began, and the instant always falls inside it", () => {
  assert.equal(dayStart(Date.parse("2026-12-10T18:29:59Z")), Date.parse("2026-12-09T18:30:00Z"));
  assert.equal(dayStart(Date.parse("2026-12-10T18:30:00Z")), Date.parse("2026-12-10T18:30:00Z"));
  for (let ms = Date.parse("2026-12-09T00:00:00Z"); ms <= Date.parse("2026-12-13T00:00:00Z"); ms += 900000) {
    const start = dayStart(ms);
    assert.ok(start <= ms, `start before the instant at ${new Date(ms).toISOString()}`);
    assert.ok(ms < start + DAY, `instant before the next start at ${new Date(ms).toISOString()}`);
    assert.equal(dayStart(start), start, `dayStart is idempotent at ${new Date(ms).toISOString()}`);
    assert.equal(dayOf(start), dayOf(ms));
  }
});

test("one bucket per IST day from the cutoff day to now, in order", () => {
  const series = dailySeries([], CUTOFF, NOW);
  assert.deepEqual(
    series.map((point) => point.date),
    ["2026-12-10", "2026-12-11", "2026-12-12"],
  );
  assert.deepEqual(series[0], { date: "2026-12-10", questions: 0, aiOnly: 0, human: 0 });
});

test("rows are counted into their IST day, human before ai-only", () => {
  const rows = [
    { created_at: Date.parse("2026-12-10T13:00:00Z"), first_response_at: Date.parse("2026-12-10T13:05:00Z") },
    {
      created_at: Date.parse("2026-12-11T01:00:00Z"),
      first_response_at: Date.parse("2026-12-11T01:01:00Z"),
      first_human_response_at: Date.parse("2026-12-11T01:30:00Z"),
    },
    { created_at: Date.parse("2026-12-12T05:00:00Z") },
  ];
  const series = dailySeries(rows, CUTOFF, NOW);
  assert.deepEqual(
    series.map((p) => [p.date, p.questions, p.aiOnly, p.human]),
    [
      ["2026-12-10", 1, 1, 0],
      ["2026-12-11", 1, 0, 1],
      ["2026-12-12", 1, 0, 0],
    ],
  );
});

test("a row after midnight IST belongs to the new day, not the UTC day it is still in", () => {
  // 00:30 IST on the 11th, which is still the 10th in UTC: UTC bucketing put this on the 10th.
  const row = { created_at: Date.parse("2026-12-10T19:00:00Z"), first_response_at: Date.parse("2026-12-10T19:05:00Z") };
  const series = dailySeries([row], CUTOFF, NOW);
  assert.deepEqual(
    series.map((p) => [p.date, p.questions]),
    [
      ["2026-12-10", 0],
      ["2026-12-11", 1],
      ["2026-12-12", 0],
    ],
  );
  assert.equal(utcDay(row.created_at), "2026-12-10");
});

test("a row before the cutoff day is dropped, not folded into the first bucket", () => {
  // 23:59 IST on the 9th: before the IST day the cutoff falls in, though it is after the UTC day start.
  const rows = [{ created_at: Date.parse("2026-12-09T18:29:00Z"), first_response_at: 1 }];
  const series = dailySeries(rows, CUTOFF, NOW);
  assert.equal(
    series.reduce((total, point) => total + point.questions, 0),
    0,
  );
});

test("a single day gives a single bucket", () => {
  // 05:30 to 23:30 IST on the 12th, both inside the same IST day.
  const series = dailySeries([], Date.parse("2026-12-12T00:00:00Z"), Date.parse("2026-12-12T18:00:00Z"));
  assert.equal(series.length, 1);
  assert.equal(series[0].date, "2026-12-12");
});

export {};
