// Repeats calculations that miss tiles once these are loaded, one calculation at a time.
// The tiles of one link fit in the caches, those of all links together may not. Loaded
// together they push each other out, and no link ever gets complete.
export class Completion {
  // load(wanted) resolves when every tile is loaded or has failed. onChange runs when busy
  // starts or ends.
  constructor(load, { pauseMs = 300, rounds = 3, onChange = () => {} } = {}) {
    Object.assign(this, { load, pauseMs, rounds, onChange });
    this.running = 0;
    this.turn = Promise.resolve();
  }
  get busy() {
    return this.running > 0;
  }
  // calculate() returns { wanted, ... }. wanted is what its last result missed. Resolves to
  // the result with all tiles, or null once current() is false. A result that still misses
  // tiles after the last round has them in wanted.
  async run(calculate, wanted, current) {
    if (this.running++ === 0) this.onChange();
    try {
      // Wait for a pause, so dragging does not request tiles along the way.
      await new Promise((resolve) => setTimeout(resolve, this.pauseMs));
      if (!current()) return null;
      const job = this.turn.then(async () => {
        let found = null;
        for (let i = 0; i < this.rounds && wanted.length; i++) {
          if (!current()) return null;
          await this.load(wanted);
          if (!current()) return null;
          found = await calculate();
          wanted = found.wanted;
        }
        return current() ? found : null;
      });
      this.turn = job.catch(() => {});
      return await job;
    } finally {
      if (--this.running === 0) this.onChange();
    }
  }
}
