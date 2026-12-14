// The store is the two copies it replaced, so the proof is differential: for a
// corpus of cache states, prune and clear must leave exactly the keys, in exactly
// the order, that the old inline implementation left.
export {};

const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  createDecisionCacheStore,
  cacheTtlMs,
  MAX_CACHE_ENTRIES,
  DEFAULT_CACHE_TTL_MS,
} = require("./decisionCacheStore");

const REFERENCE_MAX = 2048;

// A frozen copy of what jevDecision.ts and veyDecision.ts each did inline.
function referencePrune(cache: Map<string, { expiresAt: number }>, now: number) {
  for (const [key, hit] of cache) {
    if (hit.expiresAt <= now) cache.delete(key);
  }
  while (cache.size > REFERENCE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function referenceStats(stats: { calls: number; cacheHits: number }, size: number) {
  return { ...stats, cacheSize: size };
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Entries are inserted oldest-first, some already expired, so a prune has both
// things to do: drop the expired ones and trim the oldest to the cap.
function buildState(count: number, expiredShare: number, now: number, seed: number) {
  const rand = mulberry32(seed);
  const entries: Array<[string, { expiresAt: number; result: { action: string } }]> = [];
  for (let index = 0; index < count; index += 1) {
    const expired = rand() < expiredShare;
    entries.push([
      `key-${index}`,
      {
        expiresAt: expired ? now - 1 - index : now + 1000 + index,
        result: { action: index % 2 ? "respond" : "existing" },
      },
    ]);
  }
  return entries;
}

const NOW = 1_700_000_000_000;

for (const count of [0, 1, 2047, 2048, 2049, 2500]) {
  for (const expiredShare of [0, 0.5, 1]) {
    test(`prune leaves the same keys in the same order: ${count} entries, ${expiredShare * 100}% expired`, () => {
      const entries = buildState(count, expiredShare, NOW, count * 31 + Math.round(expiredShare * 100));

      const reference = new Map<string, { expiresAt: number; result: { action: string } }>(entries);
      referencePrune(reference, NOW);

      const store = createDecisionCacheStore();
      for (const [key, value] of entries) store.cache.set(key, value);
      store.stats.calls = 7;
      store.stats.cacheHits = 3;
      store.prune(NOW);

      assert.deepEqual(Array.from(store.cache.keys()), Array.from(reference.keys()));
      assert.equal(store.cache.size, reference.size);
      assert.ok(store.cache.size <= REFERENCE_MAX);
      assert.deepEqual(store.getStats(), referenceStats({ calls: 7, cacheHits: 3 }, reference.size));
    });
  }
}

test("prune drops an entry whose expiry is exactly now, not just before it", () => {
  const store = createDecisionCacheStore();
  store.cache.set("edge", { expiresAt: NOW, result: { action: "existing" } });
  store.cache.set("alive", { expiresAt: NOW + 1, result: { action: "existing" } });
  const reference = new Map<string, { expiresAt: number }>([
    ["edge", { expiresAt: NOW }],
    ["alive", { expiresAt: NOW + 1 }],
  ]);
  referencePrune(reference, NOW);
  store.prune(NOW);
  assert.deepEqual(Array.from(store.cache.keys()), Array.from(reference.keys()));
  assert.deepEqual(Array.from(store.cache.keys()), ["alive"]);
});

test("prune with no argument uses the clock, like the call sites did", () => {
  const store = createDecisionCacheStore();
  store.cache.set("stale", { expiresAt: Date.now() - 1, result: { action: "existing" } });
  store.cache.set("fresh", { expiresAt: Date.now() + 60_000, result: { action: "existing" } });
  store.prune();
  assert.deepEqual(Array.from(store.cache.keys()), ["fresh"]);
});

test("clear empties the cache and the in-flight map, and keeps the counters", () => {
  const store = createDecisionCacheStore();
  store.cache.set("a", { expiresAt: NOW + 1000, result: { action: "existing" } });
  store.inflight.set("a", Promise.resolve({ action: "existing" }));
  store.stats.calls = 2;
  store.stats.cacheHits = 1;
  store.clear();
  assert.equal(store.cache.size, 0);
  assert.equal(store.inflight.size, 0);
  assert.deepEqual(store.getStats(), { calls: 2, cacheHits: 1, cacheSize: 0 });
});

test("two stores do not share state", () => {
  const jev = createDecisionCacheStore();
  const vey = createDecisionCacheStore();
  jev.cache.set("k", { expiresAt: NOW + 1000, result: { action: "respond" } });
  jev.stats.calls = 1;
  assert.equal(vey.cache.size, 0);
  assert.deepEqual(vey.getStats(), { calls: 0, cacheHits: 0, cacheSize: 0 });
});

test("the cap and the default TTL are the numbers both modules exported", () => {
  assert.equal(MAX_CACHE_ENTRIES, 2048);
  assert.equal(DEFAULT_CACHE_TTL_MS, 120_000);
});

test("cacheTtlMs reads the env var per call and falls back on anything unusable", () => {
  const name = "ORRY_TEST_CACHE_TTL_MS";
  const cases: Array<[string | undefined, number]> = [
    ["5000", 5000],
    ["250.5", 250.5],
    ["0", 120_000],
    ["-1", 120_000],
    ["abc", 120_000],
    ["", 120_000],
    [undefined, 120_000],
  ];
  try {
    for (const [value, expected] of cases) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
      assert.equal(cacheTtlMs(name), expected, `env=${JSON.stringify(value)}`);
    }
    // Read per call, not frozen at import: the same module sees the new value.
    process.env[name] = "750";
    assert.equal(cacheTtlMs(name), 750);
  } finally {
    delete process.env[name];
  }
});
