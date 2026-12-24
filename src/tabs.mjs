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

// Wide screens: the link cards and the terrain profile share the area under the map, one at
// a time, so the profile can be tall. Phones use the tabs above instead.
const LOWER = "radiation-map-lower";
export const LOWER_TABS = ["link", "terrain"];
export const readLower = (text) => (LOWER_TABS.includes(text) ? text : LOWER_TABS[0]);
export function initLowerTabs(onChange = () => {}) {
  let tab, open = true;
  const fold = document.getElementById("lowerFold");
  try {
    open = localStorage.getItem(LOWER + "-open") !== "false";
    tab = readLower(localStorage.getItem(LOWER));
  } catch {
    tab = LOWER_TABS[0];
  }
  const buttons = [...document.querySelectorAll("#lowertabs [data-lower]")];
  const apply = () => {
    document.body.dataset.lower = tab;
    document.body.dataset.lowerOpen = String(open);
    fold.setAttribute("aria-expanded", String(open));
    fold.setAttribute("aria-label", open ? "Collapse panel" : "Expand panel");
    for (const b of buttons) {
      b.setAttribute("aria-selected", String(b.dataset.lower === tab));
      b.tabIndex = b.dataset.lower === tab ? 0 : -1;
    }
    try {
      localStorage.setItem(LOWER, tab);
      localStorage.setItem(LOWER + "-open", String(open));
    } catch {}
    onChange(tab);
  };
  for (const b of buttons)
    b.onclick = () => {
      ({ tab, open } = pressTab({ tab, open }, b.dataset.lower));
      apply();
    };
  fold.onclick = () => {
    open = !open;
    apply();
  };
  document.getElementById("lowertabs").onkeydown = (e) => {
    const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!d) return;
    open = true;
    tab = LOWER_TABS[(LOWER_TABS.indexOf(tab) + d + LOWER_TABS.length) % LOWER_TABS.length];
    apply();
    document.getElementById("lower-" + tab).focus();
  };
  apply();
}
