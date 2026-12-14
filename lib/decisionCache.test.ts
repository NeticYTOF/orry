const { test } = require("node:test");
const assert = require("node:assert/strict");
const { pruneCache } = require("./decisionCache") as typeof import("./decisionCache");

const NOW = 1_000_000;

function cacheOf(entries: Array<[string, number]>) {
  const cache = new Map<string, { expiresAt: number }>();
  for (const [key, expiresAt] of entries) cache.set(key, { expiresAt });
  return cache;
}

test("an entry whose expiry has passed is dropped", () => {
  const cache = cacheOf([
    ["gone", NOW - 1],
    ["live", NOW + 1],
  ]);
  pruneCache(cache, 10, NOW);
  assert.deepEqual([...cache.keys()], ["live"]);
});

test("an entry expiring exactly now counts as expired", () => {
  const cache = cacheOf([["edge", NOW]]);
  pruneCache(cache, 10, NOW);
  assert.equal(cache.size, 0);
});

test("nothing is dropped while the cache is inside its cap", () => {
  const cache = cacheOf([
    ["a", NOW + 1000],
    ["b", NOW + 1000],
  ]);
  pruneCache(cache, 2, NOW);
  assert.deepEqual([...cache.keys()], ["a", "b"]);
});

test("over the cap, the oldest insertions go first", () => {
  const cache = cacheOf([
    ["first", NOW + 1000],
    ["second", NOW + 1000],
    ["third", NOW + 1000],
  ]);
  pruneCache(cache, 1, NOW);
  assert.deepEqual([...cache.keys()], ["third"]);
});

test("a cap of zero empties the cache", () => {
  const cache = cacheOf([["only", NOW + 1000]]);
  pruneCache(cache, 0, NOW);
  assert.equal(cache.size, 0);
});

export {};
