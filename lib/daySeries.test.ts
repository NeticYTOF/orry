const { test } = require("node:test");
const assert = require("node:assert/strict");
const { utcDay, dailySeries } = require("./daySeries") as typeof import("./daySeries");

const CUTOFF = Date.parse("2026-12-10T12:00:00Z");
const NOW = Date.parse("2026-12-12T06:00:00Z");

test("utcDay renders the UTC calendar day, not the local one", () => {
  assert.equal(utcDay(Date.parse("2026-12-10T00:00:00Z")), "2026-12-10");
  assert.equal(utcDay(Date.parse("2026-12-10T23:59:59Z")), "2026-12-10");
});

test("one bucket per day from the cutoff day to now, in order", () => {
  const series = dailySeries([], CUTOFF, NOW);
  assert.deepEqual(
    series.map((point) => point.date),
    ["2026-12-10", "2026-12-11", "2026-12-12"],
  );
  assert.deepEqual(series[0], { date: "2026-12-10", questions: 0, aiOnly: 0, human: 0 });
});

test("rows are counted into their day, human before ai-only", () => {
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

test("a row before the cutoff day is dropped, not folded into the first bucket", () => {
  const rows = [{ created_at: Date.parse("2026-12-09T23:59:00Z"), first_response_at: 1 }];
  const series = dailySeries(rows, CUTOFF, NOW);
  assert.equal(
    series.reduce((total, point) => total + point.questions, 0),
    0,
  );
});

test("a single day gives a single bucket", () => {
  const series = dailySeries([], Date.parse("2026-12-12T00:00:00Z"), Date.parse("2026-12-12T23:00:00Z"));
  assert.equal(series.length, 1);
  assert.equal(series[0].date, "2026-12-12");
});

export {};
