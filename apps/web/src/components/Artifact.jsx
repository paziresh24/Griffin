// An artifact (server artifacts.mjs): a page the agent published, shown in the chat as its own card.
// Each call is one version. HTML runs in a sandboxed frame (/media/:id/page); Markdown and SVG are
// drawn like any file of theirs.
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AppWindow, Code2, Download, Eye, Loader2, Maximize2, X } from "lucide-react";
import { useApiBase } from "../base.js";
import { textDir } from "../dir.js";
import { holdLayout } from "../layout-hold.js";
import { num, t } from "../i18n.js";
import { Markdown } from "./Markdown.jsx";

const KINDS = { html: () => t("صفحه"), markdown: () => t("سند"), svg: () => t("طرح") };
const EXTENSION = { html: "html", markdown: "md", svg: "svg" };
const texts = new Map(); // url -> source, so a card does not reload (and jump) when its chat opens again

function useSource(url, wanted) {
  const [text, setText] = useState(() => texts.get(url) ?? null);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (!wanted) return undefined;
    if (texts.has(url)) {
      setText(texts.get(url));
      return undefined;
    }
    let alive = true;
    const release = holdLayout();
    fetch(url, { credentials: "same-origin" })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`http ${r.status}`))))
      .then((body) => {
        texts.set(url, body);
        if (texts.size > 24) texts.delete(texts.keys().next().value);
        if (alive) setText(body);
      })
      .catch((e) => alive && setError(e.message))
      .finally(release);
    return () => {
      alive = false;
      release();
    };
  }, [url, wanted]);
  return { text, error };
}

function Body({ artifact, url, code, full }) {
  const { text, error } = useSource(url, code || artifact.type === "markdown");
  const height = full ? "h-full" : "h-96";
  if (error) return <p className="px-3 py-2 text-xs text-bad-text">{error}</p>;
  if (code || artifact.type === "markdown") {
    if (text === null) return <p className={`${height} px-3 py-2 text-xs text-muted-foreground`}>{t("در حال بارگذاری…")}</p>;
    if (code) return <pre dir="ltr" className={`scrollbar-thin overflow-auto bg-muted/50 px-3 py-2 font-mono text-xs leading-5 ${full ? "h-full" : "max-h-96"}`}>{text}</pre>;
    const dir = textDir(text) === "ltr" ? "ltr" : "rtl";
    return (
      <div className={`scrollbar-thin sd-block overflow-auto px-4 py-3 text-sm ${full ? "h-full" : "max-h-96"}`} dir={dir}>
        <Markdown dir={dir}>{text}</Markdown>
      </div>
    );
  }
  if (artifact.type === "svg") return <img src={url} alt={artifact.title} className={`w-full bg-white object-contain ${full ? "h-full" : "max-h-96"}`} />;
  return <iframe key={url} src={`${url}/page`} title={artifact.title} sandbox="allow-scripts allow-modals" className={`block w-full bg-white ${height}`} />;
}

const BUTTON = "press flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:size-11";

export function ArtifactCard({ args = {}, result }) {
  const base = useApiBase();
  const [code, setCode] = useState(false);
  const [full, setFull] = useState(false);
  const artifact = result?.artifact;

  useEffect(() => {
    if (!full) return undefined;
    const close = (event) => event.key === "Escape" && setFull(false);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", close);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", close);
    };
  }, [full]);

  if (!artifact) {
    const title = args.title || t("آرتیفکت");
    return (
      <div className="my-2 flex items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm">
        {result === undefined ? <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" /> : <AppWindow className="size-4 shrink-0 text-muted-foreground" />}
        <span dir={textDir(title)} className={`min-w-0 flex-1 truncate font-medium ${result === undefined ? "shimmer" : ""}`}>{title}</span>
      </div>
    );
  }

  const url = `${base}/media/${artifact.mediaId}`;
  const name = `${artifact.title.replace(/[\\/:*?"<>|]+/g, " ").trim() || artifact.id}.${EXTENSION[artifact.type]}`;
  const header = (
    <div className="flex items-center gap-2 border-b px-3 py-1.5">
      <AppWindow className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <p dir={textDir(artifact.title)} className="truncate text-sm font-medium">{artifact.title}</p>
        <p className="truncate text-xs text-muted-foreground">{KINDS[artifact.type]?.() || artifact.type} · {t("نسخهٔ {n}", { n: num(artifact.version) })}</p>
      </div>
      <button type="button" className={BUTTON} onClick={() => setCode(!code)} aria-pressed={code} title={code ? t("پیش‌نمایش") : t("کد")} aria-label={code ? t("پیش‌نمایش") : t("کد")}>
        {code ? <Eye className="size-4" /> : <Code2 className="size-4" />}
      </button>
      <a className={BUTTON} href={url} download={name} title={t("دانلود")} aria-label={t("دانلود")}>
        <Download className="size-4" />
      </a>
      <button type="button" className={BUTTON} onClick={() => setFull(!full)} title={full ? t("بستن") : t("نمایش تمام‌صفحه")} aria-label={full ? t("بستن") : t("نمایش تمام‌صفحه")}>
        {full ? <X className="size-5" /> : <Maximize2 className="size-4" />}
      </button>
    </div>
  );

  if (full) {
    return (
      <>
        <div className="my-2 rounded-lg border bg-card px-3 py-2 text-sm text-muted-foreground">{t("{title} — تمام‌صفحه باز است", { title: artifact.title })}</div>
        {createPortal(
          <div className="fixed inset-0 z-50 flex flex-col bg-background/95 p-2 backdrop-blur sm:p-4" role="dialog" aria-modal="true" aria-label={artifact.title}>
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card shadow-2xl">
              {header}
              <div className="min-h-0 flex-1"><Body artifact={artifact} url={url} code={code} full /></div>
            </div>
          </div>,
          document.body,
        )}
      </>
    );
  }

  return (
    <div className="my-2 overflow-hidden rounded-lg border bg-card">
      {header}
      <Body artifact={artifact} url={url} code={code} />
    </div>
  );
}
