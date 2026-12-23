// Spreads the cells of a coverage run over several workers. Each worker gets the terrain and
// obstacle tiles once, then takes chunks of cells one after another. The first workers use the GPU
// where there is one, the others the CPU. A fast GPU needs several cores to prepare its work and
// to use the results. Chunks grow with the speed of their worker. Each has a second chunk waiting,
// so it goes on while the page is busy.
const FIRST = 256, // cells of the first chunk, before the speed of a worker is known
  FIRST_GPU = 4096,
  CHUNK_MAX = 2 ** 18,
  CHUNK_MS = 250, // how long a chunk should take
  LAST_MS = 20, // and at least at the end, where all workers should finish together
  BUDGET = 2 ** 31, // memory for all copies of the tiles where the browser does not tell its size
  DEVICE_SHARE = 2 ** 29, // per GB of navigator.deviceMemory, which often stops at 8
  GPU_BUDGET = 2 ** 30, // graphics memory, unknown to browsers. Each GPU worker has a copy too.
  GPU_WORKERS = 4;

// Cells of the next chunk. rate: cells per ms of this worker, 0 when unknown. all: rate of all
// workers together. left: cells nobody has taken.
export function chunkSize({ rate, all, left, gpu = false }) {
  if (!rate) return Math.min(left, gpu ? FIRST_GPU : FIRST);
  const ms = Math.max(LAST_MS, Math.min(CHUNK_MS, left / all));
  return Math.min(left, CHUNK_MAX, Math.max(64, Math.ceil(rate * ms)));
}

// Every worker holds its own copy of the tiles, as the browser cannot share them without
// cross-origin isolation. Fewer workers than cores when the copies would not fit.
export function workerCount({ bytes, cores = 4, memory }) {
  const budget = memory ? memory * DEVICE_SHARE : BUDGET,
    // One core stays free for the page.
    fit = bytes > 0 ? Math.floor(budget / bytes) : Infinity;
  return Math.max(1, Math.min(cores - 1, 32, fit));
}

export const gpuWorkers = (bytes) =>
  Math.max(1, Math.min(GPU_WORKERS, bytes > 0 ? Math.floor(GPU_BUDGET / bytes) : GPU_WORKERS));

// The same tiles with one shared array for all that are flat at the same height, like open sea.
// Copies of the map for a worker keep them shared.
export function shareFlat(tiles) {
  const flat = new Map(),
    out = new Map();
  for (const [key, tile] of tiles ?? []) {
    const same = tile?.length && tile.every((x) => x === tile[0]),
      kind = same && tile.length + "/" + tile[0];
    if (same && !flat.has(kind)) flat.set(kind, tile);
    out.set(key, same ? flat.get(kind) : tile);
  }
  return out;
}

// Size of the typed arrays in maps of tiles, shared ones once. A tile is one array or an object
// holding some.
export function mapBytes(...maps) {
  let sum = 0;
  for (const map of maps)
    if (map instanceof Map)
      for (const tile of new Set(map.values()))
        sum +=
          tile?.byteLength ??
          Object.values(tile ?? {}).reduce((n, part) => n + (part?.byteLength ?? 0), 0);
  return sum;
}

export class CoveragePool {
  // create() makes one worker. At most max run at the same time.
  // At most gpus of them try the GPU.
  constructor(create, max, gpus = 1) {
    this.create = create;
    this.max = max;
    this.gpus = gpus;
    this.workers = [];
    this.note = ""; // name of the GPU, or why there is none
    this.ready = false; // whether the first worker has a GPU
    this.failed = false; // whether a GPU stopped or gave other results than the CPU
  }
  // setup is copied to each worker. passes hold positions (u, v pairs) per quality level.
  // onResult(pass, start, result, engine) gets the results of consecutive cells from start in
  // the positions of that pass, in any order. Resolves when every cell is done and rejects
  // on the first error.
  run(setup, passes, onResult) {
    return new Promise((resolve, reject) => {
      const sizes = passes.map((p) => p.positions.length / 2),
        rates = [];
      let left = sizes.reduce((sum, n) => sum + n, 0),
        open = left, // cells without a result
        pass = 0,
        start = 0,
        over = false;
      const fail = (e) => {
          if (over) return;
          over = true;
          reject(e);
        },
        feed = (worker, i) => {
          if (!left) return;
          while (start === sizes[pass]) {
            pass++;
            start = 0;
          }
          // Workers still starting count as fast as the slowest one known.
          const known = rates.filter(Boolean),
            all =
              known.reduce((sum, r) => sum + r, 0) +
              (rates.length - known.length) * (known.length ? Math.min(...known) : 0),
            size = chunkSize({ rate: rates[i], all, left, gpu: worker.gpu }),
            end = Math.min(sizes[pass], start + size);
          worker.chunks.push({ cells: end - start, gpu: !!worker.gpu });
          worker.postMessage({
            chunk: {
              pass,
              start,
              gpu: !!worker.gpu, // whether its size is meant for the GPU
              positions: passes[pass].positions.slice(2 * start, 2 * end),
            },
          });
          left -= end - start;
          start = end;
        };
      if (!open) return resolve();
      const add = () => {
        const i = this.workers.length;
        if (over || this.stopped || !left || i >= this.max) return;
        const worker = this.create();
        worker.chunks = []; // those it has
        this.workers.push(worker);
        rates.push(0);
        worker.onerror = (e) => fail(Error(e.message || "Coverage worker unavailable"));
        worker.onmessage = ({ data }) => {
          if (over) return;
          if (data.error) return fail(Error(data.error));
          if (data.ready) {
            worker.gpu = data.gpu;
            if (!i) {
              this.note = data.note;
              this.ready = data.gpu;
            }
            feed(worker, i);
            return feed(worker, i);
          }
          if (!data.done) {
            try {
              onResult(data.pass, data.start, data.result, data.engine);
            } catch (e) {
              fail(e);
            }
            return;
          }
          const { cells, gpu } = worker.chunks.shift();
          open -= cells;
          this.failed ||= !!data.failed;
          worker.gpu = data.gpu;
          // Without the GPU its speed is another one.
          rates[i] = gpu === data.gpu ? cells / Math.max(data.ms, 0.1) : 0;
          if (open) return feed(worker, i);
          over = true;
          this.stop();
          resolve();
        };
        worker.postMessage({ setup, gpu: i < this.gpus, spare: i > 0 });
        // Copying the tiles takes a moment. The page can draw between two workers.
        setTimeout(add);
      };
      add();
    });
  }
  // What the run did with the GPU, for the user. used: whether it calculated any cells.
  gpuText(used) {
    if (used) return "GPU: " + this.note;
    if (this.failed) return "GPU off: " + this.note + " failed or differed from the CPU";
    if (this.note && !this.ready) return "GPU off: " + this.note;
    return "GPU not used: the run ended before it had started";
  }
  stop() {
    this.stopped = true;
    for (const worker of this.workers) worker.terminate();
    this.workers = [];
  }
}
