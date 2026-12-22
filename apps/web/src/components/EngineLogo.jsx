import { useState } from "react";
import { centeredLogoSvg, ENGINE_LOGOS } from "../engine-logos.js";

export { ACP_LOGO, engineLogoId, engineIconSrc } from "../engine-logos.js";

const sized = centeredLogoSvg;
const dataUrl = (svg) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
const IMG = Object.fromEntries(Object.entries(ENGINE_LOGOS).filter(([, l]) => l.kind === "color").map(([id, l]) => [id, dataUrl(sized(l.svg, id))]));

/** «SubQ» → «S», «openai-hyper» → «H», «۹ ابر» → «۹»: the first letter or digit of a name, skipping a kind prefix. */
export function letterOf(name) {
  const s = String(name || "").replace(/^(openai|claude|cursor|opencode|qoder)-/i, "");
  return (s.match(/[\p{L}\p{N}]/u)?.[0] || "?").toLocaleUpperCase();
}

/** The fallback for an engine with no mark and no icon of its own (a custom endpoint whose site gave none): its
 *  initial in a muted ring, drawn as SVG so it scales and stays centred at any size, never a generic chip. */
function Lettermark({ name, tile }) {
  return (
    <span className={`${tile} text-muted-foreground`} aria-hidden data-lettermark="">
      <svg viewBox="0 0 24 24" className="block size-full">
        <circle cx="12" cy="12" r="11" fill="none" stroke="currentColor" strokeOpacity="0.45" strokeWidth="1.25" />
        <text x="12" y="12" textAnchor="middle" dominantBaseline="central" fontSize="12" fontWeight="600" fill="currentColor">{letterOf(name)}</text>
      </svg>
    </span>
  );
}

/** An engine's built-in mark, else the icon of its own site, else the fallback mark, else its lettermark (`name`). */
export function EngineLogo({ id, iconSrc, fallbackId, fallback, name, className = "size-10", bare = false }) {
  const [failedSrc, setFailedSrc] = useState(null);
  const tile = `inline-flex shrink-0 items-center justify-center ${bare ? "" : "rounded-xl bg-muted"} ${className}`;
  const known = Object.hasOwn(ENGINE_LOGOS, id);
  const src = known || !iconSrc ? null : iconSrc;
  if (src && src !== failedSrc) {
    return (
      <span className={tile} aria-hidden>
        <img key={src} src={src} alt="" className={`block ${bare ? "size-full" : "size-[62%]"} object-contain`} draggable={false}
          loading="lazy" onError={() => setFailedSrc(src)} />
      </span>
    );
  }
  // An icon that failed means a custom engine: its own initial says more than a generic mark.
  const mark = known ? id : failedSrc && name ? null : fallbackId;
  const logo = Object.hasOwn(ENGINE_LOGOS, mark) ? ENGINE_LOGOS[mark] : null;
  if (!logo) return fallback || <Lettermark name={name || id} tile={tile} />;
  return (
    <span className={`${tile} text-foreground`} aria-hidden>
      {logo.kind === "color" ? (
        <img src={IMG[mark]} alt="" className={`block ${bare ? "size-full" : "size-[62%]"}`} draggable={false} />
      ) : (
        <span className={`block ${bare ? "size-full" : "size-[58%]"}`} dangerouslySetInnerHTML={{ __html: sized(logo.svg, mark) }} />
      )}
    </span>
  );
}
