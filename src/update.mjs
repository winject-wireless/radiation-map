// A new deploy while the page stays open (a pinned tab, an installed app in the
// background): this session keeps running the build it started with, so offer a
// reload instead of switching under it. Cache validators can change across CDN
// edges or encodings. Compare decoded bytes after HTTP revalidation instead.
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

// Failed reads and files loaded after startup are not evidence of a deploy.
export const changed = (base, now) =>
  Object.keys(base).some((u) => base[u] && now[u] && base[u] !== now[u]);

async function fingerprint(url) {
  try {
    const r = await fetch(url, { cache: "no-cache", redirect: "error", signal: AbortSignal.timeout(15000) });
    if (r.status !== 200) return null;
    // A captive portal or hosting fallback can return HTML for a script.
    const path = new URL(url).pathname;
    const type = r.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (/\.m?js$/.test(path) && !/\/(java|ecma)script$/.test(type)) return null;
    if (path.endsWith(".css") && type !== "text/css") return null;
    if (/\.html$|\/$/.test(path) && type !== "text/html") return null;
    const bytes = await r.arrayBuffer();
    if (!bytes.byteLength) return null;
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest)).join(".");
  } catch {
    return null;
  }
}

export function watchUpdates(offer, { first = 8000, every = CHECK_MS, gap = MIN_GAP_MS } = {}) {
  if (!/^https?:$/.test(location.protocol)) return;
  let base = null,
    last = 0,
    checking = false,
    shown = false;
  const check = async () => {
    if (checking || shown || document.hidden || Date.now() - last < gap) return;
    last = Date.now();
    checking = true;
    try {
      const urls = base ? Object.keys(base) : ownFiles(performance.getEntriesByType("resource"));
      const now = Object.fromEntries(await Promise.all(urls.map(async (u) => [u, await fingerprint(u)])));
      if (!base) {
        if (Object.values(now).some(Boolean)) base = now;
      } else if (changed(base, now)) {
        shown = true;
        offer(() => location.reload());
      }
    } finally {
      checking = false;
    }
  };
  if (document.readyState === "complete") setTimeout(check, first);
  else addEventListener("load", () => setTimeout(check, first));
  document.addEventListener("visibilitychange", check);
  setInterval(check, every);
}
