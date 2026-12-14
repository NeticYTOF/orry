// The cache store the two decision engines keep: one expiring map, the in-flight
// map that dedupes concurrent evaluations of the same state, the call counters, and
// the prune/clear/stats operations. jevDecision and veyDecision spelled all of it
// twice, byte for byte apart from the map value type and the env var name.
const { pruneCache } = require("./decisionCache");

const MAX_CACHE_ENTRIES = 2048;
const DEFAULT_CACHE_TTL_MS = 120 * 1000;

// Read per call, not once at import: a test (or a running process) may set the
// variable after the module has loaded.
function cacheTtlMs(envName: string): number {
  const n = Number(process.env[envName]);
  if (Number.isFinite(n) && n > 0) return n;
  return DEFAULT_CACHE_TTL_MS;
}

interface Expiring<R> {
  expiresAt: number;
  result: R;
}

interface DecisionCacheStore<R> {
  cache: Map<string, Expiring<R>>;
  inflight: Map<string, Promise<R>>;
  stats: { calls: number; cacheHits: number };
  prune: (now?: number) => void;
  clear: () => void;
  getStats: () => { calls: number; cacheHits: number; cacheSize: number };
}

function createDecisionCacheStore<R = unknown>(): DecisionCacheStore<R> {
  const cache = new Map<string, Expiring<R>>();
  const inflight = new Map<string, Promise<R>>();
  const stats = { calls: 0, cacheHits: 0 };
  return {
    cache,
    inflight,
    stats,
    prune(now = Date.now()) {
      pruneCache(cache, MAX_CACHE_ENTRIES, now);
    },
    clear() {
      cache.clear();
      inflight.clear();
    },
    getStats() {
      return { ...stats, cacheSize: cache.size };
    },
  };
}

export = { createDecisionCacheStore, cacheTtlMs, MAX_CACHE_ENTRIES, DEFAULT_CACHE_TTL_MS };
