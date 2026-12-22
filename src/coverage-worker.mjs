import { terrainSampler } from "./terrain.mjs?v=long-coverage";
import { calculate, accelerator } from "./coverage.mjs?v=long-coverage";
// data.passes lists the positions of each quality level, coarse first.
self.onmessage = async ({ data }) => {
  try {
    const { passes, tiles, ...config } = data;
    const gpu =
      config.opts.model === "terrain"
        ? await accelerator().catch(() => null)
        : null;
    const ground = terrainSampler(tiles);
    for (let pass = 0; pass < passes.length; pass++)
      await calculate(
        { ...config, positions: passes[pass] },
        ground,
        gpu,
        (start, result, engine) =>
          postMessage(
            { pass, start, result, engine },
            Object.values(result).map((array) => array.buffer),
          ),
      );
    postMessage({ done: true });
  } catch (e) {
    postMessage({ error: e.message });
  }
};
