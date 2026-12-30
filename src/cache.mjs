export function createSigCache(maxEntries = 2000, maxBytes = 16 * 1024 * 1024) {
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || !Number.isSafeInteger(maxBytes) || maxBytes < 1)
    throw new RangeError('Invalid cache limits');
  let bytes = 0;
  const store = new Map();
  let hits = 0;
  let misses = 0;

  function makeKey(ecosystem, version, pkg, symbol) {
    const name = ecosystem === 'node' && !pkg.startsWith('node:') ? 'node:' + pkg : pkg;
    return JSON.stringify([ecosystem, version ?? null, name, symbol]);
  }

  function get(key) {
    if (!store.has(key)) return null;
    hits++;
    const entry = store.get(key);
    entry.hit_count++;
    return { ...structuredClone(entry.value), cache: 'hit', cache_hits: entry.hit_count };
  }

  function set(key, value) {
    misses++;
    const size = Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(value));
    if (store.has(key)) {
      bytes -= store.get(key).size;
      store.delete(key);
    }
    if (size <= maxBytes) {
      while (store.size >= maxEntries || bytes + size > maxBytes) {
        const oldest = store.keys().next().value;
        bytes -= store.get(oldest).size;
        store.delete(oldest);
      }
      store.set(key, { value: structuredClone(value), hit_count: 1, size });
      bytes += size;
    }
    return { ...structuredClone(value), cache: 'miss', cache_hits: 1 };
  }

  function stats() {
    return { entries: store.size, hits, misses };
  }

  return { makeKey, get, set, stats };
}
