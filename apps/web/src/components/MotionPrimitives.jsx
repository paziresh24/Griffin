import { useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

const EASE = [0.22, 1, 0.36, 1];

/** Smooth height + opacity accordion used across tools, reasoning, asks, peeks & panels. */
export function Collapse({ open, className = "", children }) {
  const reduced = useReducedMotion();
  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.div
          key="collapse"
          initial={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
          animate={reduced ? { opacity: 1 } : { height: "auto", opacity: 1 }}
          exit={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
          transition={{ duration: reduced ? 0.1 : 0.2, ease: EASE }}
          className={`overflow-hidden ${className}`}
        >
          {children}
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

/**
 * The page switch (chat ↔ a section ↔ a module): the new page fades in (CSS .g-page-in). Opacity only,
 * and no exit wait: a transform would make the page a containing block for its fixed/sticky children
 * (composer, sheets), and waiting for the old page to leave would delay every click. Not the first page,
 * not when reduced, and not when goHash already cross-fades the whole page (View Transitions).
 */
export function PageStage({ routeKey, className = "h-full min-h-0 flex-1", children }) {
  return (
    <Stage key={routeKey} className={className}>
      {children}
    </Stage>
  );
}
let firstStage = true;
function Stage({ className, children }) {
  const [fade] = useState(() => {
    const fades = !firstStage && !("routeFade" in document.documentElement.dataset);
    firstStage = false;
    return fades;
  });
  return <div className={fade ? `${className} g-page-in` : className}>{children}</div>;
}

/** Clean, consistent empty state with icon anchor, title, hint and optional action button. */
export function EmptyState({ icon: Icon, title, hint = null, action = null, className = "" }) {
  return (
    <div className={`flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed bg-card/40 px-5 py-8 text-center ${className}`}>
      {Icon ? (
        <span className="flex size-10 items-center justify-center rounded-xl bg-muted/80 text-muted-foreground">
          <Icon className="size-5" aria-hidden />
        </span>
      ) : null}
      <p className="text-sm font-medium text-foreground/90">{title}</p>
      {hint ? <p className="max-w-sm text-xs leading-6 text-muted-foreground">{hint}</p> : null}
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  );
}
