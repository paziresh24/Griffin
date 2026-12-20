import { lazy, Suspense, useEffect } from "react";
import { holdLayout } from "../layout-hold.js";

// Markdown (streamdown and its parsers, ~120 KB brotli) is a chunk of its own, and code highlighting
// (shiki, ~40 KB) another one that loads only for text with a fenced block (MarkdownImpl.jsx): the home
// page, Settings and the sections never need them. A chat's route starts loading them with the page
// (main.jsx); until they are here the text shows plain, and a chat that is opening waits for them.
let impl = null;
let loading = null;
export function preloadMarkdown() {
  loading ||= import("./MarkdownImpl.jsx").then((m) => (impl = m));
  return loading;
}
const LazyMarkdown = lazy(() => preloadMarkdown().then((m) => ({ default: m.Markdown })));

/** Streamdown's props, plus `highlight` (colour fenced code; it loads shiki when one shows up). */
export function Markdown(props) {
  if (impl) return <impl.Markdown {...props} />;
  return (
    <Suspense fallback={<PlainText text={props.children} dir={props.dir} />}>
      <LazyMarkdown {...props} />
    </Suspense>
  );
}

function PlainText({ text, dir }) {
  useEffect(() => holdLayout(), []);
  return <div dir={dir} className="whitespace-pre-wrap break-words">{text}</div>;
}
