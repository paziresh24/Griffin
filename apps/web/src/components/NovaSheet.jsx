import { useEffect, useRef, useState } from "react";
import { Dialog } from "radix-ui";
import { ArrowRight } from "lucide-react";
import { isRtl, t } from "../i18n.js";
import { useBackClose } from "../lib/back-stack.js";

// The phone layout ends where the sidebar stops being a drawer (Tailwind md, 768px): 639 left a
// 640–767px band (small tablets, a phone held sideways) with the drawer but desktop popovers (audit 12-17).
export function useIsMobile(breakpoint = 767) {
  const [mobile, setMobile] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia(`(max-width: ${breakpoint}px)`).matches : false
  );
  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const mq = window.matchMedia(`(max-width: ${breakpoint}px)`);
    const update = () => setMobile(mq.matches);
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, [breakpoint]);
  return mobile;
}

// Scrolled away from its top: the sheet body, or a list inside it that scrolls itself (the model
// picker's own max-h list). A pull down there scrolls that list back; it must not drag the sheet.
export function scrolledAbove(target, body) {
  for (let el = target; el; el = el.parentElement) {
    if (el.scrollTop > 2) return true;
    if (el === body) break;
  }
  return false;
}

/** Native Vaul-style Bottom Sheet with drag-to-dismiss, velocity physics & mobile Back support. */
export function NovaSheet({ open, onOpenChange, title, onBack = null, children }) {
  useBackClose(open, () => onOpenChange?.(false));
  useBackClose(Boolean(open && onBack), () => onBack?.());

  const bodyRef = useRef(null);
  const dragRef = useRef(null);
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    if (open) {
      setDragY(0);
      setDragging(false);
      setClosing(false);
    }
  }, [open]);

  const startDrag = (clientY, target, fromHeader) => {
    // Never hijack horizontal sliders or text inputs inside the sheet (e.g. Effort slider)
    if (target?.closest?.('[role="slider"], input, textarea, select')) return;
    if (!fromHeader && scrolledAbove(target, bodyRef.current)) return;
    dragRef.current = { startY: clientY, startTime: Date.now(), fromHeader, active: fromHeader, target };
    if (fromHeader) setDragging(true);
  };

  const moveDrag = (clientY, preventDefault) => {
    const d = dragRef.current;
    if (!d) return;
    const raw = clientY - d.startY;
    if (!d.active) {
      if (raw > 8 && !scrolledAbove(d.target, bodyRef.current)) {
        d.active = true;
        d.startY = clientY;
        d.startTime = Date.now();
        setDragging(true);
      } else if (raw < -8) {
        dragRef.current = null;
        return;
      } else {
        return;
      }
    }
    const dy = clientY - d.startY;
    if (dy >= 0) {
      preventDefault?.();
      setDragY(dy);
    } else {
      // Subtle Vaul-like upward rubber-band resistance
      setDragY(-Math.min(18, Math.pow(-dy, 0.55)));
    }
  };

  const endDrag = () => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d || !d.active) {
      setDragging(false);
      return;
    }
    const elapsed = Math.max(1, Date.now() - d.startTime);
    const velocity = dragY / elapsed;
    setDragging(false);
    if (dragY > 85 || (dragY > 36 && velocity > 0.45)) {
      setClosing(true);
      setDragY(520);
      setTimeout(() => {
        onOpenChange?.(false);
      }, 160);
    } else {
      setDragY(0);
    }
  };

  const overlayOpacity = closing ? 0 : Math.max(0.08, 1 - Math.max(0, dragY) / 340);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay
          className="g-nova-sheet-overlay fixed inset-0 z-[70] bg-black/55 backdrop-blur-[1px]"
          style={{
            opacity: dragging || closing ? overlayOpacity : undefined,
            transition: dragging ? "none" : "opacity 180ms ease",
          }}
        />
        <Dialog.Content
          dir={isRtl ? "rtl" : "ltr"}
          aria-describedby={undefined}
          onTouchMove={(e) => { if (e.touches.length === 1) moveDrag(e.touches[0].clientY, () => { if (e.cancelable) e.preventDefault(); }); }}
          onTouchEnd={endDrag}
          onTouchCancel={endDrag}
          onPointerMove={(e) => { if (e.pointerType === "mouse" && dragRef.current) moveDrag(e.clientY); }}
          onPointerUp={(e) => { if (e.pointerType === "mouse" && dragRef.current) endDrag(); }}
          style={{
            animation: dragging || closing ? "none" : undefined,
            transform: dragY !== 0 ? `translateY(${dragY}px)` : undefined,
            transition: dragging ? "none" : "transform 220ms cubic-bezier(0.32, 0.72, 0, 1)",
          }}
          className="g-nova-sheet fixed inset-x-0 bottom-0 z-[71] flex max-h-[86dvh] flex-col rounded-t-[22px] border-t bg-popover text-popover-foreground shadow-2xl outline-none"
        >
          <div
            className="g-nova-sheet-drag-zone shrink-0 cursor-grab select-none active:cursor-grabbing"
            style={{ touchAction: "none" }}
            onTouchStart={(e) => { if (e.touches.length === 1) startDrag(e.touches[0].clientY, e.target, true); }}
            onPointerDown={(e) => { if (e.pointerType === "mouse" && e.button === 0) startDrag(e.clientY, e.target, true); }}
          >
            <div className="flex justify-center pb-1.5 pt-2.5">
              <span className="h-1 w-10 rounded-full bg-foreground/22" aria-hidden="true" />
            </div>
            {title || onBack ? (
              <div className="g-nova-sheet-head flex items-center gap-2 border-b px-4 pb-3 pt-1">
                {onBack ? (
                  <button
                    type="button"
                    onClick={onBack}
                    aria-label={t("بازگشت")}
                    className="flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <ArrowRight className="rtl-mirror size-4" />
                  </button>
                ) : null}
                <Dialog.Title className="min-w-0 flex-1 truncate text-[15px] font-semibold text-foreground">
                  {title}
                </Dialog.Title>
              </div>
            ) : (
              <Dialog.Title className="sr-only">{t("منو")}</Dialog.Title>
            )}
          </div>
          <div
            ref={bodyRef}
            onTouchStart={(e) => { if (e.touches.length === 1) startDrag(e.touches[0].clientY, e.target, false); }}
            className="g-nova-sheet-body scrollbar-thin min-h-0 flex-1 overflow-y-auto px-2 pb-[max(env(safe-area-inset-bottom),14px)] pt-2"
          >
            {children}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
