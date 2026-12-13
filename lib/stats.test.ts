process.env.ORRY_DB_PATH = ":memory:";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const db = require("./db");
const cache = require("./cache");
const stats = require("./stats");

function withCounts(counts: Record<string, number>, known: number, run: () => void) {
  const realCounts = db.metricCounts;
  const realKnown = cache.cachedCount;
  db.metricCounts = () => Object.entries(counts).map(([kind, count]) => ({ kind, count }));
  cache.cachedCount = () => known;
  try {
    run();
  } finally {
    db.metricCounts = realCounts;
    cache.cachedCount = realKnown;
  }
}

test("relativeTime says never for a missing or zero timestamp", () => {
  assert.equal(stats.relativeTime(null), "never");
  assert.equal(stats.relativeTime(undefined), "never");
  assert.equal(stats.relativeTime(0), "never");
});

test("relativeTime reads minutes, hours and days", () => {
  const now = Date.now();
  assert.equal(stats.relativeTime(now - 20 * 1000), "just now");
  // 30s rounds to one minute, so the boundary is not where it looks.
  assert.equal(stats.relativeTime(now - 30 * 1000), "1m ago");
  assert.equal(stats.relativeTime(now - 59 * 60 * 1000), "59m ago");
  assert.equal(stats.relativeTime(now - 90 * 60 * 1000), "2h ago");
  assert.equal(stats.relativeTime(now - 25 * 60 * 60 * 1000), "1d ago");
});

test("coverageStats pins the denominator and both percentages", () => {
  withCounts({ answer_docs: 2, answer_chat: 1, answer_link: 1, fallback: 1, silent: 1, cache_hit: 3 }, 10, () => {
    const s = stats.coverageStats();
    assert.equal(s.asked, 6);
    assert.equal(s.counts.answer_docs, 2);
    assert.equal(s.rate, 33);
    assert.equal(s.instant, 75);
    assert.equal(s.known, 10);
    assert.equal(s.cacheHits, 3);
  });
});

test("coverageStats returns zero rather than NaN when nothing was asked", () => {
  withCounts({}, 0, () => {
    const s = stats.coverageStats();
    assert.equal(s.asked, 0);
    assert.equal(s.rate, 0);
    assert.equal(s.instant, 0);
    assert.ok(Number.isFinite(s.rate));
    assert.ok(Number.isFinite(s.instant));
  });
});

export {};
