import { useEffect, useState } from "react";
import { Block, Streamdown } from "streamdown";
import { normalizeRtlWrappers, textDir } from "../dir.js";
import { holdLayout } from "../layout-hold.js";
import { SmartLink } from "./SmartLink.jsx";

// Each markdown block (paragraph, list, heading, table) takes its own direction from its own text, so an
// English paragraph in a Persian answer sits on the left and a Persian one on the right (owner 2026-10-25).
// A block with no letters (a number, an emoji) keeps the sheet's direction.
function DirBlock(props) {
  const dir = textDir(props.content);
  return <Block {...props} dir={dir === "auto" ? props.dir : dir} />;
}

// Code highlighting loads with the first fenced block on the page; until then the block shows its plain
// code (streamdown's own fallback). One object each, so Streamdown's memo holds.
const NO_PLUGINS = {};
// Links drawn as what they point at (SmartLink.jsx); a caller's own components still win.
const LINKS = { a: SmartLink };
let withCode = null;
let codeLoading = null;
const FENCE = /(^|\n)\s*(```|~~~)/;
function useCodePlugin(text, wanted) {
  const need = wanted && !withCode && FENCE.test(typeof text === "string" ? text : "");
  const [, setLoaded] = useState(false);
  useEffect(() => {
    if (!need) return undefined;
    let alive = true;
    const release = holdLayout();
    codeLoading ||= import("@streamdown/code").then((m) => {
      withCode = { code: m.code };
    });
    codeLoading.then(() => alive && setLoaded(true), () => {}).finally(release);
    return () => {
      alive = false;
      release();
    };
  }, [need]);
  return wanted && withCode ? withCode : NO_PLUGINS;
}

export function Markdown({ highlight = false, children, components, ...props }) {
  const normalized = typeof children === "string" ? normalizeRtlWrappers(children) : children;
  const plugins = useCodePlugin(normalized, highlight);
  return (
    <Streamdown BlockComponent={DirBlock} plugins={plugins} components={components ? { ...LINKS, ...components } : LINKS} {...props}>
      {normalized}
    </Streamdown>
  );
}
