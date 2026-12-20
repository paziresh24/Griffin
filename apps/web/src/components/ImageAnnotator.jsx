import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, Circle, Download, Minus, Paperclip, Square, Undo2, X } from "lucide-react";
import { t } from "../i18n.js";
import { COLORS, attachToComposer, drawAll, drawShape, fitSize, makeShape, markedName, strokeFor } from "../annotate.js";

const TOOL_ICONS = { arrow: ArrowUpRight, rect: Square, circle: Circle, line: Minus };
const toolLabel = (k) => ({ arrow: t("فلش"), rect: t("مستطیل"), circle: t("دایره"), line: t("خط") })[k];

/** The picture with a drawing layer: arrow, rectangle, circle, line; undo; then attach to the message or download. */
export function ImageAnnotator({ src, name, replaceId = null, onClose, onAttached }) {
  const canvasRef = useRef(null);
  const imgRef = useRef(null);
  const draft = useRef(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tool, setTool] = useState("arrow");
  const [color, setColor] = useState(COLORS[0]);
  const [shapes, setShapes] = useState([]);

  const paint = useCallback((list, extra) => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img) return;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    drawAll(ctx, list);
    if (extra) drawShape(ctx, extra);
  }, []);

  useEffect(() => {
    let alive = true;
    const img = new Image();
    img.onload = () => {
      if (!alive) return;
      imgRef.current = img;
      const { width, height } = fitSize(img.naturalWidth, img.naturalHeight);
      const canvas = canvasRef.current;
      if (!canvas) return;
      canvas.width = width;
      canvas.height = height;
      setReady(true);
    };
    img.onerror = () => alive && setFailed(true);
    img.src = src;
    return () => { alive = false; };
  }, [src]);

  useEffect(() => { if (ready) paint(shapes); }, [ready, shapes, paint]);

  const point = (e) => {
    const canvas = canvasRef.current;
    const r = canvas.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * canvas.width, y: ((e.clientY - r.top) / r.height) * canvas.height };
  };
  const size = () => { const c = canvasRef.current; return strokeFor(c.width, c.height); };

  const onDown = (e) => {
    if (!ready) return;
    e.preventDefault();
    canvasRef.current.setPointerCapture?.(e.pointerId);
    draft.current = { from: point(e), shape: null };
  };
  const onMove = (e) => {
    const d = draft.current;
    if (!d) return;
    d.shape = makeShape(tool, d.from, point(e), color, size());
    paint(shapes, d.shape);
  };
  const onUp = (e) => {
    const d = draft.current;
    draft.current = null;
    if (!d) return;
    const shape = makeShape(tool, d.from, point(e), color, size());
    if (shape) setShapes((list) => [...list, shape]);
    else paint(shapes);
  };

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); setShapes((l) => l.slice(0, -1)); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const toBlob = () => new Promise((resolve) => canvasRef.current.toBlob(resolve, "image/png"));
  const attach = async () => {
    const blob = await toBlob();
    if (!blob) return;
    attachToComposer(new File([blob], markedName(name), { type: "image/png" }), replaceId);
    onAttached?.();
  };
  const download = async () => {
    const blob = await toBlob();
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = markedName(name);
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  const btn = "flex size-8 items-center justify-center rounded-full text-white/85 hover:bg-white/15 disabled:opacity-35";
  return (
    <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-3" onClick={(e) => e.stopPropagation()}>
      <div className="flex flex-wrap items-center justify-center gap-1 rounded-full bg-white/10 p-1 backdrop-blur-md" dir="ltr">
        {Object.keys(TOOL_ICONS).map((k) => {
          const Icon = TOOL_ICONS[k];
          return (
            <button key={k} type="button" onClick={() => setTool(k)} className={`${btn} ${tool === k ? "bg-white/25" : ""}`} title={toolLabel(k)} aria-label={toolLabel(k)} aria-pressed={tool === k}>
              <Icon className="size-4" />
            </button>
          );
        })}
        <span className="mx-0.5 h-4 w-px bg-white/20" aria-hidden="true" />
        {COLORS.map((c) => (
          <button key={c} type="button" onClick={() => setColor(c)} className={`size-5 rounded-full border ${color === c ? "border-white ring-2 ring-white/60" : "border-white/40"}`} style={{ background: c }} aria-label={c} aria-pressed={color === c} />
        ))}
        <span className="mx-0.5 h-4 w-px bg-white/20" aria-hidden="true" />
        <button type="button" onClick={() => setShapes((l) => l.slice(0, -1))} disabled={!shapes.length} className={btn} title={t("برگرداندن", { ctx: "undo" })} aria-label={t("برگرداندن", { ctx: "undo" })}><Undo2 className="size-4" /></button>
        <button type="button" onClick={download} disabled={!ready} className={btn} title={t("دانلود")} aria-label={t("دانلود")}><Download className="size-4" /></button>
        <button type="button" onClick={attach} disabled={!ready} className="flex h-8 items-center gap-1 rounded-full bg-white/20 px-3 text-xs text-white hover:bg-white/30 disabled:opacity-35"><Paperclip className="size-3.5" />{t("پیوست به پیام")}</button>
        <button type="button" onClick={onClose} className={btn} title={t("بستن علامت‌گذاری")} aria-label={t("بستن علامت‌گذاری")}><X className="size-4" /></button>
      </div>
      {failed ? <p className="text-sm text-white/80">{t("این تصویر برای علامت‌گذاری باز نشد.")}</p> : null}
      <canvas
        ref={canvasRef}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        className="min-h-0 max-h-full max-w-full cursor-crosshair touch-none select-none rounded-lg object-contain shadow-2xl"
        style={{ opacity: ready ? 1 : 0 }}
      />
    </div>
  );
}
