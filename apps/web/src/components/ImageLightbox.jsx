import { useCallback, useEffect, useState } from "react";
import { Dialog } from "radix-ui";
import { ChevronLeft, ChevronRight, Download, Pencil, RotateCcw, X, ZoomIn, ZoomOut } from "lucide-react";
import { ImageAnnotator } from "./ImageAnnotator.jsx";
import { isRtl, t } from "../i18n.js";
import { useBackClose } from "../lib/back-stack.js";

const EVENT = "griffin:lightbox";

/** Open one image (or a gallery via items + index) inside the app instead of spawning a new browser tab. */
export function openImageLightbox(payload) {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: payload }));
}

export function ImageLightboxHost() {
  const [state, setState] = useState(null); // { items: [{ src, alt, caption, name }], index }
  const [zoom, setZoom] = useState(1);
  const [marking, setMarking] = useState(false);

  useEffect(() => {
    const onOpen = (e) => {
      const d = e.detail;
      if (!d) return;
      const items = Array.isArray(d.items) && d.items.length
        ? d.items
        : d.src ? [{ src: d.src, alt: d.alt || "", caption: d.caption || "", name: d.name || "", replaceId: d.replaceId || null }] : [];
      if (!items.length) return;
      const index = Math.max(0, Math.min(d.index || 0, items.length - 1));
      setZoom(1);
      setMarking(false);
      setState({ items, index });
    };
    window.addEventListener(EVENT, onOpen);
    return () => window.removeEventListener(EVENT, onOpen);
  }, []);

  const close = useCallback(() => {
    setState(null);
    setZoom(1);
    setMarking(false);
  }, []);
  useBackClose(Boolean(state), close);

  const step = useCallback((delta) => {
    setZoom(1);
    setMarking(false);
    setState((s) => (s && s.items.length > 1 ? { ...s, index: (s.index + delta + s.items.length) % s.items.length } : s));
  }, []);

  useEffect(() => {
    if (!state) return;
    const onKey = (e) => {
      if (e.key === "+" || e.key === "=") { e.preventDefault(); setZoom((z) => Math.min(4, +(z + 0.5).toFixed(2))); }
      else if (e.key === "-") { e.preventDefault(); setZoom((z) => Math.max(1, +(z - 0.5).toFixed(2))); }
      else if (e.key === "0") { e.preventDefault(); setZoom(1); }
      else if (e.key === "ArrowRight" && state.items.length > 1) { e.preventDefault(); step(isRtl ? -1 : 1); }
      else if (e.key === "ArrowLeft" && state.items.length > 1) { e.preventDefault(); step(isRtl ? 1 : -1); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state, step]);

  if (!state) return null;
  const current = state.items[state.index];
  const multi = state.items.length > 1;
  const label = current.caption || current.alt || current.name || t("تصویر");

  return (
    <Dialog.Root open onOpenChange={(o) => { if (!o) close(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/88 backdrop-blur-sm" />
        <Dialog.Content
          dir={isRtl ? "rtl" : "ltr"}
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => e.preventDefault()}
          className="fixed inset-0 z-[71] flex flex-col text-white outline-none"
        >
          <Dialog.Title className="sr-only">{label}</Dialog.Title>

          {/* Floating top bar */}
          <header className="flex shrink-0 items-center justify-between gap-3 px-3 pb-2 pt-[max(env(safe-area-inset-top),0.75rem)] sm:px-5">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-white/90" dir="auto">{label}</p>
              {multi ? (
                <p className="text-xs text-white/60 tabular-nums">{state.index + 1} / {state.items.length}</p>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-1 rounded-full bg-white/10 p-1 backdrop-blur-md">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(1, +(z - 0.5).toFixed(2)))}
                disabled={zoom <= 1}
                className="flex size-8 items-center justify-center rounded-full text-white/85 hover:bg-white/15 disabled:opacity-35"
                title={t("کوچک‌نمایی")}
                aria-label={t("کوچک‌نمایی")}
              >
                <ZoomOut className="size-4" />
              </button>
              <button
                type="button"
                onClick={() => setZoom((z) => (z === 1 ? 2 : 1))}
                className="min-w-11 rounded-full px-1.5 py-1 text-center font-mono text-xs text-white/85 hover:bg-white/15"
                title={t("تغییر بزرگ‌نمایی")}
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(4, +(z + 0.5).toFixed(2)))}
                disabled={zoom >= 4}
                className="flex size-8 items-center justify-center rounded-full text-white/85 hover:bg-white/15 disabled:opacity-35"
                title={t("بزرگ‌نمایی")}
                aria-label={t("بزرگ‌نمایی")}
              >
                <ZoomIn className="size-4" />
              </button>
              {zoom !== 1 ? (
                <button
                  type="button"
                  onClick={() => setZoom(1)}
                  className="flex size-8 items-center justify-center rounded-full text-white/85 hover:bg-white/15"
                  title={t("اندازهٔ اصلی")}
                  aria-label={t("اندازهٔ اصلی")}
                >
                  <RotateCcw className="size-3.5" />
                </button>
              ) : null}
              <span className="mx-0.5 h-4 w-px bg-white/20" aria-hidden="true" />
              <button
                type="button"
                onClick={() => { setZoom(1); setMarking((m) => !m); }}
                className={`flex size-8 items-center justify-center rounded-full text-white/85 hover:bg-white/15 ${marking ? "bg-white/25" : ""}`}
                title={t("علامت‌گذاری روی عکس")}
                aria-label={t("علامت‌گذاری روی عکس")}
                aria-pressed={marking}
              >
                <Pencil className="size-4" />
              </button>
              <a
                href={current.src}
                download={current.name || "image"}
                className="flex size-8 items-center justify-center rounded-full text-white/85 hover:bg-white/15"
                title={t("دانلود")}
                aria-label={t("دانلود")}
              >
                <Download className="size-4" />
              </a>
              <button
                type="button"
                onClick={close}
                className="flex size-8 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20"
                title={t("بستن")}
                aria-label={t("بستن")}
              >
                <X className="size-4" />
              </button>
            </div>
          </header>

          {/* Image stage (click backdrop closes; click image toggles zoom) */}
          <div
            onClick={(e) => { if (e.target === e.currentTarget) close(); }}
            className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto p-3 pb-[max(env(safe-area-inset-bottom),1rem)] sm:p-6"
          >
            {multi ? (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); step(-1); }}
                className="fixed start-3 top-1/2 z-10 flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur hover:bg-black/80"
                aria-label={t("قبلی", { ctx: "image" })}
              >
                {isRtl ? <ChevronRight className="size-5" /> : <ChevronLeft className="size-5" />}
              </button>
            ) : null}

            {marking ? (
              <ImageAnnotator key={current.src} src={current.src} name={current.name || current.alt} replaceId={current.replaceId || null} onClose={() => setMarking(false)} onAttached={close} />
            ) : (
              <img
                src={current.src}
                alt={current.alt || label}
                onClick={(e) => { e.stopPropagation(); setZoom((z) => (z === 1 ? 2 : 1)); }}
                style={zoom > 1 ? { width: `${zoom * 100}%`, maxWidth: "none", maxHeight: "none" } : undefined}
                className={`select-none rounded-lg shadow-2xl transition-transform duration-150 ${zoom > 1 ? "cursor-zoom-out" : "max-h-full max-w-full cursor-zoom-in object-contain"}`}
              />
            )}

            {multi ? (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); step(1); }}
                className="fixed end-3 top-1/2 z-10 flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur hover:bg-black/80"
                aria-label={t("بعدی")}
              >
                {isRtl ? <ChevronLeft className="size-5" /> : <ChevronRight className="size-5" />}
              </button>
            ) : null}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
