import { terrainSampler } from "./terrain.mjs?v=gpu-paths";
import { calculate } from "./coverage.mjs?v=gpu-paths";
import { gpuTracer } from "./coverage-gpu.mjs?v=gpu-paths";
// One worker of a CoveragePool. The first message holds the terrain and the radios. Each
// chunk after it holds the positions of some cells of one quality level.
let config, ground, gpu, spare, leaving;
// Messages are handled one at a time: the first chunk arrives while the setup still waits for
// the GPU, and calculate() shares its buffers between calls.
let queue = Promise.resolve();
const JUDGE_MS = 100;
function dropGpu() {
  gpu?.destroy();
  gpu = null;
}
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
    const { pass, start, positions } = data.chunk;
    // Chunks from here on are sized for the CPU.
    if (!data.chunk.gpu) dropGpu();
    const warm = gpu?.trusted,
      began = performance.now();
    await calculate({ ...config, positions }, ground, gpu, (first, result, engine) =>
      postMessage(
        { pass, start: start + first, result, engine },
        Object.values(result).map((array) => array.buffer),
      ),
    );
    const ms = performance.now() - began;
    // The GPU has enough to do without this worker, which can calculate on its own. The first
    // chunk and short ones tell nothing: they wait for the only batch they have.
    if (spare && warm && ms > JUDGE_MS && gpu.waited > ms / 2) leaving = true;
    if (gpu) gpu.waited = 0;
    // Not trying again for every chunk.
    const failed = !!gpu?.failed;
    if (failed) dropGpu();
    // The chunk already waiting is sized for the GPU, so that one still uses it.
    postMessage({ done: true, ms, gpu: !!gpu && !leaving, failed });
  } catch (e) {
    postMessage({ error: e.message });
  }
}
self.onmessage = ({ data }) => {
  queue = queue.then(() => handle(data));
};
