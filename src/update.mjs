// A new deploy while the page stays open (a pinned tab, an installed app in the
// background): this session keeps running the build it started with, so offer a
// reload instead of switching under it. The files this page loaded (HTML, CSS,
// modules, workers) are asked for their validators (ETag / Last-Modified)
// without the cache; the first answer is the baseline, a later difference means
// a new build is live.
export const CHECK_MS = 10 * 60 * 1000;
export const MIN_GAP_MS = 60 * 1000;

export const ownFiles = (entries, here = location.href) => {
  const origin = new URL(here).origin,
    urls = new Set([new URL(here).href.split("#")[0]]);
  for (const e of entries) {
    const u = new URL(e.name, here);
    if (u.origin === origin && /\.(mjs|js|css|html|webmanifest)$|\/$/.test(u.pathname)) urls.add(u.href);
  }
  return [...urls];
};

// true when a file of the baseline has another validator now. A file that
// could not be read (null) says nothing.
export const changed = (base, now) =>
  Object.keys(base).some((u) => base[u] && now[u] && base[u] !== now[u]);

const validator = async (url) => {
  try {
    const r = await fetch(url, { method: "HEAD", cache: "no-store" });
    if (!r.ok) return null;
    return r.headers.get("etag") || r.headers.get("last-modified") || null;
  } catch {
    return null;
  }
};

export function watchUpdates(offer, { first = 8000, every = CHECK_MS, gap = MIN_GAP_MS } = {}) {
  if (!/^https?:$/.test(location.protocol)) return;
  let base = null,
    last = 0,
    shown = false;
  const check = async () => {
    if (shown || document.hidden || Date.now() - last < gap) return;
    last = Date.now();
    const urls = ownFiles(performance.getEntriesByType("resource")),
      now = Object.fromEntries(await Promise.all(urls.map(async (u) => [u, await validator(u)])));
    if (!base) {
      if (Object.values(now).some(Boolean)) base = now;
      return;
    }
    if (changed(base, now)) {
      shown = true;
      offer(() => location.reload());
    }
  };
  if (document.readyState === "complete") setTimeout(check, first);
  else addEventListener("load", () => setTimeout(check, first));
  document.addEventListener("visibilitychange", check);
  setInterval(check, every);
}
