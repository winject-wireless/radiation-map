import { terrainSampler } from "./terrain.mjs?v=canopy-server";
import { calculate, accelerator } from "./coverage.mjs?v=worker-pool";
// One worker of a CoveragePool. The first message holds the terrain and the radios. Each
// chunk after it holds the positions of some cells of one quality level.
let config, ground, gpu;
// Messages are handled one at a time: the first chunk arrives while the setup still waits for
// the GPU, and calculate() shares its buffers between calls.
let queue = Promise.resolve();
async function handle(data) {
  try {
    if (data.setup) {
      const { tiles, wide, ...rest } = data.setup;
      config = rest;
      ground = terrainSampler(tiles, wide);
      gpu =
        config.opts.model === "terrain"
          ? await accelerator().catch(() => null)
          : null;
      return;
    }
    const { pass, start, positions } = data.chunk;
    await calculate({ ...config, positions }, ground, gpu, (first, result, engine) => {
      // calculate() gives the GPU up for the rest of its call when it fails once. Not trying
      // again for every chunk.
      if (engine === "CPU") gpu = null;
      postMessage(
        { pass, start: start + first, result, engine },
        Object.values(result).map((array) => array.buffer),
      );
    });
    postMessage({ done: true });
  } catch (e) {
    postMessage({ error: e.message });
  }
}
self.onmessage = ({ data }) => {
  queue = queue.then(() => handle(data));
};
