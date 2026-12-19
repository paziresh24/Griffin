import { Code2, Cpu } from "lucide-react";
import { useState } from "react";
import { ENGINE_LOGOS } from "../engine-logos.js";

export { ACP_LOGO, engineLogoId, engineIconSrc } from "../engine-logos.js";

const sized = (svg) =>
  svg
    .replace(/\s(?:width|height)="[^"]*"/g, "")
    .replace("<svg ", '<svg width="100%" height="100%" ');
const dataUrl = (svg) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
const IMG = Object.fromEntries(Object.entries(ENGINE_LOGOS).filter(([, l]) => l.kind === "color").map(([id, l]) => [id, dataUrl(sized(l.svg))]));

/** An engine's built-in mark, else the icon of its own site, else the fallback. */
export function EngineLogo({ id, iconSrc, fallbackId, fallback, className = "size-10", bare = false }) {
  const [failedSrc, setFailedSrc] = useState(null);
  const tile = `inline-flex shrink-0 items-center justify-center ${bare ? "" : "rounded-xl bg-muted"} ${className}`;
  const known = Object.hasOwn(ENGINE_LOGOS, id);
  const src = known || !iconSrc ? null : iconSrc;
  if (src && src !== failedSrc) {
    return (
      <span className={tile} aria-hidden>
        <img key={src} src={src} alt="" className={`${bare ? "size-full" : "size-[62%]"} object-contain`} draggable={false}
          loading="lazy" onError={() => setFailedSrc(src)} />
      </span>
    );
  }
  const mark = known ? id : fallbackId;
  const logo = Object.hasOwn(ENGINE_LOGOS, mark) ? ENGINE_LOGOS[mark] : null;
  if (!logo) {
    if (fallback) return fallback;
    const Fallback = id === "qoder" ? Code2 : Cpu;
    return (
      <span className={`${tile} text-muted-foreground`} aria-hidden>
        <Fallback className={bare ? "size-full" : "size-[55%]"} />
      </span>
    );
  }
  return (
    <span className={`${tile} text-foreground`} aria-hidden>
      {logo.kind === "color" ? (
        <img src={IMG[mark]} alt="" className={bare ? "size-full" : "size-[62%]"} draggable={false} />
      ) : (
        <span className={`block ${bare ? "size-full" : "size-[58%]"}`} dangerouslySetInnerHTML={{ __html: sized(logo.svg) }} />
      )}
    </span>
  );
}
