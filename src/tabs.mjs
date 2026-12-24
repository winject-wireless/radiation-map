// Phone layout: the panels under the map are tabs, and the open tab folds away
// (tap it again, or the arrow) to give the map the whole screen. On wide screens
// the tab bar is hidden and every panel is shown, so this only sets two
// attributes on <body> that the stylesheet reads.
const KEY = "radiation-map-tab";
export const TABS = ["points", "coverage", "propagation", "link", "terrain"];

// stored = {tab, open}; anything unknown falls back to the first tab, open.
export function readTabState(text) {
  let v = null;
  try {
    v = JSON.parse(text);
  } catch {}
  return {
    tab: TABS.includes(v?.tab) ? v.tab : TABS[0],
    open: v?.open !== false,
  };
}

// Click on a tab: another tab opens it, the open tab folds.
export function pressTab(state, tab) {
  return state.tab === tab && state.open ? { tab, open: false } : { tab, open: true };
}

export function initTabs(onChange = () => {}) {
  let state;
  try {
    state = readTabState(localStorage.getItem(KEY));
  } catch {
    state = readTabState(null);
  }
  const buttons = [...document.querySelectorAll(".tabbar [data-tab]")],
    fold = document.getElementById("tabFold");
  const apply = () => {
    document.body.dataset.tab = state.tab;
    document.body.dataset.sheet = state.open ? "open" : "closed";
    for (const b of buttons) {
      b.setAttribute("aria-selected", String(b.dataset.tab === state.tab));
      b.tabIndex = b.dataset.tab === state.tab ? 0 : -1;
    }
    fold.setAttribute("aria-expanded", String(state.open));
    fold.setAttribute("aria-label", state.open ? "Collapse panel" : "Expand panel");
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch {}
    onChange(state);
  };
  for (const b of buttons)
    b.onclick = () => {
      state = pressTab(state, b.dataset.tab);
      apply();
    };
  fold.onclick = () => {
    state = { ...state, open: !state.open };
    apply();
  };
  document.getElementById("tabbar").onkeydown = (e) => {
    const i = TABS.indexOf(state.tab),
      d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!d) return;
    state = { tab: TABS[(i + d + TABS.length) % TABS.length], open: true };
    apply();
    document.getElementById("tab-" + state.tab).focus();
  };
  apply();
}
