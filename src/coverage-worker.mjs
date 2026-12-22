import { terrainSampler } from "./terrain.mjs?v=review-1";
import { calculate, accelerator } from "./coverage.mjs?v=review-1";
self.onmessage = async ({ data }) => {
  try {
    const gpu =
      data.opts.model === "terrain"
        ? await accelerator().catch(() => null)
        : null;
    const { values, valid, invalid, engine } = await calculate(
      data,
      terrainSampler(data.tiles),
      gpu,
      (progress, engine) => postMessage({ progress, engine }),
    );
    postMessage({ values, valid, invalid, engine }, [values.buffer]);
  } catch (e) {
    postMessage({ error: e.message });
  }
};
