import { useEffect, useRef } from "react";

// LIFO stack wired to window.history so Android hardware Back / iOS swipe-back closes
// the topmost sheet, lightbox, drawer, search screen, or full-screen mobile panel
// without leaving the app or corrupting hash navigation.
export function createBackStack(win) {
  const stack = [];
  let seq = 0;
  let pendingSkip = 0;
  let bound = false;

  const onPopState = () => {
    if (pendingSkip > 0) {
      pendingSkip -= 1;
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
      // Only rewind our own history entry if no newer route/hash replaced it.
      const sameHash = (win?.location?.hash || "") === entry.hash;
      const isTopState = win?.history?.state?.__griffinBack === id;
      if (sameHash && isTopState) {
        pendingSkip += 1;
        try { win.history.back(); } catch { pendingSkip = Math.max(0, pendingSkip - 1); }
      }
    };
  };

  return {
    push,
    size: () => stack.length,
    destroy: () => {
      if (bound && win && typeof win.removeEventListener === "function") {
        win.removeEventListener("popstate", onPopState);
      }
      bound = false;
      stack.length = 0;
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
