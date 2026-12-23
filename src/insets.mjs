// The installed Android app can come back from a reload with the page running
// under the navigation buttons and no safe-area inset that says so, which hides
// the tab bar and the footer. The height usable just before the reload is kept,
// and a page that comes back taller by about one navigation bar leaves the
// difference free (--lost-inset in style.css).
const KEY = "radiation-map-usable";
const MIN = 12, // px, a gesture bar
  MAX = 100; // px, more is another window size and not a system bar

// before and now = {w, h}: window width and the height free of system bars.
export function lostInset(before, now) {
  if (!before || before.w !== now.w) return 0;
  const lost = Math.round(now.h - before.h);
  return lost >= MIN && lost <= MAX ? lost : 0;
}

export function initInsets(logo) {
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:fixed;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)";
  document.body.append(probe);
  const app = matchMedia("(display-mode: standalone)").matches,
    reloaded = performance.getEntriesByType("navigation")[0]?.type === "reload";
  let before = null,
    lost = 0;
  const measure = () => {
    const css = getComputedStyle(probe),
      top = parseFloat(css.paddingTop) || 0,
      bottom = parseFloat(css.paddingBottom) || 0;
    return { w: innerWidth, h: innerHeight - top - bottom, top, bottom };
  };
  const apply = () => {
    lost = lostInset(before, measure());
    document.body.style.setProperty("--lost-inset", lost + "px");
  };
  if (app) {
    try {
      if (reloaded) before = JSON.parse(sessionStorage.getItem(KEY));
    } catch {}
    addEventListener("resize", apply);
    addEventListener("pagehide", () => {
      const { w, h } = measure();
      try {
        sessionStorage.setItem(KEY, JSON.stringify({ w, h: h - lost }));
      } catch {}
    });
    apply();
  }
  // The numbers behind the layout, for a report from a phone.
  logo.addEventListener("click", () => {
    const m = measure();
    alert(
      [
        "Layout",
        `window ${innerWidth} × ${innerHeight}, outer ${outerWidth} × ${outerHeight}`,
        `visible ${Math.round(visualViewport?.height ?? 0)}, screen ${screen.width} × ${screen.height}, available ${screen.availHeight}`,
        `insets top ${m.top}, bottom ${m.bottom}, added ${lost}`,
        `before reload ${before ? before.w + " × " + before.h : "—"}`,
        `page ${Math.round(document.body.getBoundingClientRect().height)}, app ${app}, reload ${reloaded}, ratio ${devicePixelRatio}`,
      ].join("\n"),
    );
  });
}
