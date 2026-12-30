export const CHECK_MS = 60_000;

export function watchUpdates(offer) {
  const sw = navigator.serviceWorker;
  if (!sw || !globalThis.isSecureContext || location.protocol === "file:") return;
  let registration, checking = false, offered = false, accepted = false;
  const watched = new WeakSet();

  sw.addEventListener("controllerchange", () => {
    if (accepted) location.reload();
  });

  function observe() {
    const installing = registration.installing;
    if (installing && !watched.has(installing)) {
      watched.add(installing);
      installing.addEventListener("statechange", observe);
    }
    // First install has no incumbent. An incomplete or failed install is
    // never a reason to interrupt an open map.
    if (offered || !registration.waiting || !registration.active || !sw.controller) return;
    offered = true;
    offer(() => {
      if (accepted) return;
      accepted = true;
      const worker = registration.waiting;
      if (worker) worker.postMessage({ type: "skip-waiting" });
      else location.reload(); // Another tab already activated the update.
    });
  }

  async function check() {
    if (checking || offered || document.hidden || !navigator.onLine) return;
    checking = true;
    try {
      if (!registration) {
        registration = await sw.register("./sw.js", { updateViaCache: "none" });
        registration.addEventListener("updatefound", observe);
      } else if (!registration.installing && !registration.waiting) {
        await registration.update();
      }
      observe();
    } catch {
      // A failed registration or offline check can retry on the next tick.
    } finally {
      checking = false;
    }
  }

  window.addEventListener("focus", check);
  window.addEventListener("online", check);
  document.addEventListener("visibilitychange", check);
  setInterval(check, CHECK_MS);
  void check();
}
