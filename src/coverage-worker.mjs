import { terrainSampler } from "./terrain.mjs?v=canopy-server";
import { calculate, accelerator } from "./coverage.mjs?v=canopy-server";
// data.passes lists the positions of each quality level, coarse first.
self.onmessage = async ({ data }) => {
  try {
    const { passes, tiles, wide, ...config } = data;
    const gpu =
      config.opts.model === "terrain"
        ? await accelerator().catch(() => null)
        : null;
    const ground = terrainSampler(tiles, wide);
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
