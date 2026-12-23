// Spreads the cells of a coverage run over several workers. Each worker gets the terrain and
// obstacle tiles once, then takes chunks of cells one after another, so fast workers take more.
const CHUNK_MAX = 16384,
  CHUNK_MIN = 1024,
  PER_WORKER = 8, // chunks per worker, to even out slow ones
  BUDGET = 768 * 2 ** 20, // memory for all copies of the tiles
  DEVICE_SHARE = 2 ** 27; // of navigator.deviceMemory (GB) where the browser tells it

export const chunkSize = (cells, workers) =>
  Math.min(CHUNK_MAX, Math.max(CHUNK_MIN, Math.ceil(cells / (workers * PER_WORKER))));

// Every worker holds its own copy of the tiles, as the browser cannot share them without
// cross-origin isolation. Fewer workers than cores when the copies would not fit.
export function workerCount({ bytes, cores = 4, memory }) {
  const budget = memory ? Math.min(BUDGET, memory * DEVICE_SHARE) : BUDGET,
    // One core stays free for the page.
    fit = bytes > 0 ? Math.floor(budget / bytes) : Infinity;
  return Math.max(1, Math.min(cores - 1, 8, fit));
}

// Size of the typed arrays in maps of tiles. A tile is one array or an object holding some.
export function mapBytes(...maps) {
  let sum = 0;
  for (const map of maps)
    if (map instanceof Map)
      for (const tile of map.values())
        sum +=
          tile?.byteLength ??
          Object.values(tile ?? {}).reduce((n, part) => n + (part?.byteLength ?? 0), 0);
  return sum;
}

export class CoveragePool {
  // create() makes one worker. At most max run at the same time.
  constructor(create, max) {
    this.create = create;
    this.max = max;
    this.workers = [];
  }
  // setup is copied to each worker. passes hold positions (u, v pairs) per quality level.
  // onResult(pass, start, result, engine) gets the results of consecutive cells from start in
  // the positions of that pass, in any order. Resolves when every cell is done and rejects
  // on the first error.
  run(setup, passes, onResult) {
    return new Promise((resolve, reject) => {
      const cells = passes.reduce((sum, p) => sum + p.positions.length / 2, 0),
        size = chunkSize(cells, this.max),
        queue = [];
      passes.forEach(({ positions }, pass) => {
        for (let start = 0; start < positions.length / 2; start += size)
          queue.push({ pass, start, end: Math.min(start + size, positions.length / 2) });
      });
      let open = queue.length,
        over = false;
      const fail = (e) => {
          if (over) return;
          over = true;
          reject(e);
        },
        feed = (worker) => {
          const next = queue.shift();
          if (!next) return;
          const { pass, start, end } = next;
          worker.postMessage({
            chunk: { pass, start, positions: passes[pass].positions.slice(2 * start, 2 * end) },
          });
        };
      if (!open) return resolve();
      for (let i = 0; i < Math.min(this.max, queue.length); i++) {
        const worker = this.create();
        this.workers.push(worker);
        worker.onerror = (e) => fail(Error(e.message || "Coverage worker unavailable"));
        worker.onmessage = ({ data }) => {
          if (over) return;
          if (data.error) return fail(Error(data.error));
          if (!data.done) {
            try {
              onResult(data.pass, data.start, data.result, data.engine);
            } catch (e) {
              fail(e);
            }
            return;
          }
          if (--open) feed(worker);
          else {
            over = true;
            this.stop();
            resolve();
          }
        };
        worker.postMessage({ setup });
        feed(worker);
      }
    });
  }
  stop() {
    for (const worker of this.workers) worker.terminate();
    this.workers = [];
  }
}
