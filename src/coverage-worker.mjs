import { Terrain } from "./terrain.mjs";
import { calculate, accelerator } from "./coverage.mjs?v=stations-2";
self.onmessage = async ({ data }) => {
  try {
    const terrain = new Terrain();
    terrain.tiles = data.tiles;
    const gpu =
      data.opts.model === "terrain"
        ? await accelerator().catch(() => null)
        : null;
    const result = await calculate(
      data,
      (p) => terrain.sample(p),
      gpu,
      (progress, engine) => postMessage({ progress, engine }),
    );
    postMessage(result, [
      result.values.buffer,
      result.outgoing.buffer,
      result.incoming.buffer,
    ]);
  } catch (e) {
    postMessage({ error: e.message });
  }
};
