export function createSigCache(maxEntries = 2000) {
  const store = new Map();
  let hits = 0;
  let misses = 0;

  function makeKey(ecosystem, version, pkg, symbol) {
    return `${ecosystem}@${version || 'local'}::${pkg}::${symbol}`.toLowerCase();
  }

  function get(key) {
    if (!store.has(key)) return null;
    hits++;
    const entry = store.get(key);
    entry.hit_count++;
    return { ...entry.value, cache: 'hit', cache_hits: entry.hit_count };
  }

  function set(key, value) {
    misses++;
    if (store.size >= maxEntries) {
      const oldest = store.keys().next().value;
      store.delete(oldest);
    }
    store.set(key, { value, hit_count: 1 });
    return { ...value, cache: 'miss', cache_hits: 1 };
  }

  function stats() {
    return { entries: store.size, hits, misses };
  }

  return { makeKey, get, set, stats };
}
