// The decision cache pruner, shared by the JEV and VEY decision modules: drop expired
// entries, then trim the oldest until the cache fits its cap. It was written twice.
interface Expiring {
  expiresAt: number;
}

function pruneCache<K, V extends Expiring>(cache: Map<K, V>, maxEntries: number, now = Date.now()): void {
  for (const [key, hit] of cache) {
    if (hit.expiresAt <= now) cache.delete(key);
  }
  while (cache.size > maxEntries) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export = { pruneCache };
