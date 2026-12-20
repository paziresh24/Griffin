import { useEffect, useRef } from "react";

// LIFO stack wired to window.history so Android hardware Back / iOS swipe-back closes
// the topmost sheet, lightbox, drawer, search screen, or full-screen mobile panel
// without leaving the app or corrupting hash navigation.
export function createBackStack(win) {
  const stack = [];
  let seq = 0;
  let pendingSkip = 0;
  let bound = false;
  // Entries closed while a newer one was still above them in the history (a sheet with a sub-view,
  // NovaSheet's two entries): their history step is taken once it reaches the top (audit 12-17: each
  // such close left a dead step, so Back «did nothing» once).
  const dead = new Map(); // id -> hash it was opened on

  const trim = () => {
    const top = win?.history?.state?.__griffinBack;
    if (!top || !dead.has(top)) return;
    const hash = dead.get(top);
    dead.delete(top);
    if ((win?.location?.hash || "") !== hash) return;
    pendingSkip += 1;
    try { win.history.back(); } catch { pendingSkip = Math.max(0, pendingSkip - 1); }
  };

  const onPopState = () => {
    if (pendingSkip > 0) {
      pendingSkip -= 1;
      trim();
      return;
    }
    const top = stack.pop();
    if (top) {
      try { top.onBack(); } catch {}
    }
  };

  const ensureBound = () => {
    if (bound || !win || typeof win.addEventListener !== "function") return;
    bound = true;
    win.addEventListener("popstate", onPopState);
  };

  const push = (onBack) => {
    ensureBound();
    const id = ++seq;
    const entry = { id, onBack, hash: win?.location?.hash || "" };
    stack.push(entry);
    try {
      const prev = win?.history?.state && typeof win.history.state === "object" ? win.history.state : {};
      win?.history?.pushState?.({ ...prev, __griffinBack: id }, "");
    } catch {}

    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      const idx = stack.indexOf(entry);
      if (idx === -1) return; // already closed by hardware Back
      stack.splice(idx, 1);
      // Only rewind our own history entry if no newer route/hash replaced it; one under a newer entry
      // waits until that one is gone.
      const sameHash = (win?.location?.hash || "") === entry.hash;
      if (!sameHash) return;
      dead.set(id, entry.hash);
      trim();
    };
  };

  /**
   * Go to another page from inside a sheet or the drawer: the sheet's own history step becomes the new
   * page (replaceState) instead of a new step on top of it — closing the sheet afterwards then leaves
   * no dead step behind (audit 12-17: drawer and NovaSheet history leaks). Returns false when no sheet
   * step is on top (the caller sets the hash as usual).
   */
  const replaceTop = (hash) => {
    const top = win?.history?.state?.__griffinBack;
    if (!top) return false;
    const url = hash.startsWith("#") ? hash : `#${hash}`;
    if ((win.location.hash || "") === url) return true;
    try {
      const { __griffinBack, ...rest } = win.history.state || {};
      void __griffinBack;
      win.history.replaceState(rest, "", url);
    } catch {
      return false;
    }
    // the entry no longer owns a history step: a later close takes nothing back
    const entry = stack.find((e) => e.id === top);
    if (entry) entry.hash = "\u0000replaced";
    dead.delete(top);
    try { win.dispatchEvent(new (win.HashChangeEvent || Event)("hashchange")); } catch { /* no listener to tell */ }
    return true;
  };

  return {
    push,
    replaceTop,
    size: () => stack.length,
    destroy: () => {
      if (bound && win && typeof win.removeEventListener === "function") {
        win.removeEventListener("popstate", onPopState);
      }
      bound = false;
      stack.length = 0;
      dead.clear();
      pendingSkip = 0;
    },
  };
}

let defaultStack = null;
function getStack() {
  if (!defaultStack && typeof window !== "undefined") {
    defaultStack = createBackStack(window);
  }
  return defaultStack;
}

/** Sets the page's hash; from inside an open sheet or drawer, without leaving a history step behind. */
export function goHash(hash) {
  const go = () => {
    const s = getStack();
    if (s?.replaceTop(hash)) return;
    window.location.hash = hash;
  };
  crossfade(hash, go);
}

// A move to another chat or page cross-fades (150 ms) instead of cutting: the browser keeps a picture of
// the page as it was and fades the new one in over it. The new page is drawn after the hashchange event
// (the router reads the hash; React commits in a microtask), so the picture of it is taken a task later.
// While it runs, <html data-route-fade> tells PageStage (MotionPrimitives.jsx) not to fade the page twice.
const CROSSFADE_MS = 150;
/** change() moves the page to `hash`; with a cross-fade where the browser can and motion is welcome. */
export function crossfade(hash, change) {
  const url = hash.startsWith("#") ? hash : `#${hash}`;
  if (typeof document === "undefined" || !document.startViewTransition || window.location.hash === url || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return change();
  const root = document.documentElement;
  let transition;
  try {
    transition = document.startViewTransition(
      () =>
        new Promise((resolve) => {
          let settled = false;
          const done = () => {
            if (settled) return;
            settled = true;
            window.removeEventListener("hashchange", done);
            setTimeout(resolve, 0);
          };
          window.addEventListener("hashchange", done);
          root.dataset.routeFade = "";
          change();
          setTimeout(done, 200); // no hashchange came: never hold the page
        }),
    );
  } catch {
    change();
    return;
  }
  transition.ready
    .then(() => root.animate({ opacity: [0, 1] }, { duration: CROSSFADE_MS, easing: "ease-out", pseudoElement: "::view-transition-new(root)" }))
    .catch(() => {});
  transition.finished.finally(() => delete root.dataset.routeFade).catch(() => {});
}

export function useBackClose(active, onClose) {
  const cbRef = useRef(onClose);
  cbRef.current = onClose;
  useEffect(() => {
    if (!active) return undefined;
    const s = getStack();
    if (!s) return undefined;
    return s.push(() => cbRef.current?.());
  }, [active]);
}
