// Cached, deduplicated tile loading with limited concurrency.
// fetchTile(z, x, y) returns data, or null when the source has nothing there.
export class TileStore {
  constructor(fetchTile, { max = 192, jobMax = 128, parallel = 6, retryMs = 60000 } = {}) {
    Object.assign(this, { fetchTile, max, jobMax, parallel, retryMs });
    this.tiles = new Map();
    this.pending = new Map();
    this.failures = new Map();
    this.active = 0;
    this.waiting = [];
  }
  load(z, x, y) {
    const key = z + "/" + x + "/" + y;
    if (this.tiles.has(key)) return Promise.resolve(this.touch(key));
    if (!this.pending.has(key))
      this.pending.set(
        key,
        this.run(z, x, y, key).finally(() => this.pending.delete(key)),
      );
    return this.pending.get(key);
  }
  async run(z, x, y, key) {
    if (this.active >= this.parallel)
      await new Promise((resolve) => this.waiting.push(resolve));
    else this.active++;
    try {
      const data = await this.fetchTile(z, x, y);
      this.failures.delete(key);
      this.tiles.set(key, data);
      while (this.tiles.size > this.max)
        this.tiles.delete(this.tiles.keys().next().value);
      return data;
    } catch (e) {
      this.failures.set(key, Date.now());
      throw e;
    } finally {
      // Hand the slot straight to the next waiter.
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
  touch(key) {
    const data = this.tiles.get(key);
    this.tiles.delete(key);
    this.tiles.set(key, data);
    return data;
  }
  // Splits tile addresses into data ready now, tiles worth requesting and tiles
  // that are unavailable: recently failed, or part of a job that is too large.
  select(z, addresses) {
    const tiles = new Map(),
      wanted = [];
    let failed = 0;
    if (addresses.length > this.jobMax)
      return { tiles, wanted, failed: addresses.length };
    for (const [x, y] of addresses) {
      const key = z + "/" + x + "/" + y;
      if (this.tiles.has(key)) {
        const data = this.touch(key);
        if (data) tiles.set(x + "/" + y, data);
      } else if (Date.now() - (this.failures.get(key) ?? -Infinity) < this.retryMs)
        failed++;
      else wanted.push({ key, store: this, z, x, y });
    }
    return { tiles, wanted, failed };
  }
}
