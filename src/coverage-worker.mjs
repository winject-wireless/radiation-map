import { terrainSampler } from "./terrain.mjs?v=gpu-paths";
import { calculate } from "./coverage.mjs?v=gpu-paths";
import { gpuTracer } from "./coverage-gpu.mjs?v=gpu-paths";
// One worker of a CoveragePool. The first message holds the terrain and the radios. Each
// chunk after it holds the positions of some cells of one quality level.
let config, ground, gpu, spare;
// Messages are handled one at a time: the first chunk arrives while the setup still waits for
// the GPU, and calculate() shares its buffers between calls.
let queue = Promise.resolve();
async function handle(data) {
  try {
    if (data.setup) {
      const { tiles, wide, ...rest } = data.setup;
      config = rest;
      ground = terrainSampler(tiles, wide);
      spare = data.spare;
      let note = "";
      if (data.gpu && config.opts.model === "terrain")
        gpu = await gpuTracer(data.setup).catch((e) => void (note = e.message));
      return postMessage({ ready: true, gpu: !!gpu, note: gpu?.name ?? note });
    }
    const { pass, start, positions } = data.chunk,
      began = performance.now();
    await calculate({ ...config, positions }, ground, gpu, (first, result, engine) =>
      postMessage(
        { pass, start: start + first, result, engine },
        Object.values(result).map((array) => array.buffer),
      ),
    );
    const ms = performance.now() - began,
      // The GPU has enough to do without this worker, which can calculate on its own.
      surplus = spare && gpu?.waited > ms / 2;
    if (gpu) gpu.waited = 0;
    // Not trying again for every chunk.
    if (gpu?.failed || surplus) {
      gpu.destroy();
      gpu = null;
    }
    postMessage({ done: true, ms, gpu: !!gpu });
  } catch (e) {
    postMessage({ error: e.message });
  }
}
self.onmessage = ({ data }) => {
  queue = queue.then(() => handle(data));
};
