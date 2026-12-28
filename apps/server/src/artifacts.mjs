// Artifacts (owner 2026-12-23: «گریفین این رو بفهمه که کانسپتی به نام آرتفیکت وجود داره که میتونه خروجی
// ها یا نیاز ها رو اینطوری (مانند کلاد) پیاده سازی کنه و نمایش بده»; no new section or menu). The agent
// publishes a self-contained page (HTML, Markdown or SVG) with a title; the chat shows it as a card and
// a change is a new version of the same artifact.
//
// Each version is a media row of the chat (meta.artifact); the chat's list lives in kv
// artifacts:<chatId> = { <id>: { title, type, versions: [{ version, mediaId, bytes, at }] } } (swept
// with the chat, db.mjs). An HTML artifact is agent-written script: it is served only as artifactPage().

import { randomUUID } from "node:crypto";
import { maskSecretShapes, maskText } from "./redact.mjs";

export const ARTIFACT_TOOL = "artifact";
export const MAX_ARTIFACT_BYTES = 512 * 1024;
const MAX_VERSIONS = 100;
const MAX_PER_CHAT = 200;
const TYPES = { html: "text/html", markdown: "text/markdown", svg: "image/svg+xml" };
const EXTENSION = { html: "html", markdown: "md", svg: "svg" };
const key = (chatId) => `artifacts:${chatId}`;
const reply = (value, isError = false) => ({ ...(isError ? { isError: true } : {}), content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] });

export const listArtifacts = (store, chatId) => store.getKv(key(chatId)) || {};

/** Each {find, replace} once, in order; a find that is missing or repeated is an error, not a guess. */
export function applyEdits(text, edits) {
  let out = text;
  for (const [i, edit] of edits.entries()) {
    const find = String(edit?.find ?? "");
    const at = find ? out.indexOf(find) : -1;
    if (at < 0) return { error: `edit ${i + 1}: the text to find is not in the artifact` };
    if (out.indexOf(find, at + 1) >= 0) return { error: `edit ${i + 1}: the text to find is there more than once; give more of it` };
    out = out.slice(0, at) + String(edit?.replace ?? "") + out.slice(at + find.length);
  }
  return { text: out };
}

export function saveArtifact(store, chatId, { action, id, title, type, content, edits }) {
  const all = { ...listArtifacts(store, chatId) };
  const current = action === "update" ? all[id] : null;
  if (action !== "create" && action !== "update") return { error: "action must be create or update" };
  if (action === "update" && !current) return { error: `no artifact ${id || ""} in this chat (ids: ${Object.keys(all).join(", ") || "none"})` };
  const kind = current?.type || type;
  if (!TYPES[kind]) return { error: "type must be html, markdown or svg" };
  const name = maskText(String(title || current?.title || "")).trim().slice(0, 120);
  if (!name) return { error: "title is required" };
  let text = typeof content === "string" && content.trim() ? content : null;
  if (text === null && current && Array.isArray(edits) && edits.length) {
    const last = store.getMedia(current.versions.at(-1).mediaId);
    if (!last) return { error: "the last version is gone: send the whole content" };
    const edited = applyEdits(Buffer.from(last.data).toString("utf8"), edits);
    if (edited.error) return edited;
    text = edited.text;
  }
  if (text === null) return { error: current ? "give content (the whole page) or edits" : "content is required" };
  const data = Buffer.from(maskSecretShapes(text), "utf8");
  if (data.length > MAX_ARTIFACT_BYTES) return { error: `the artifact is ${data.length} bytes; the limit is ${MAX_ARTIFACT_BYTES}` };
  if (!current && Object.keys(all).length >= MAX_PER_CHAT) return { error: `at most ${MAX_PER_CHAT} artifacts in a chat` };
  if (current && current.versions.length >= MAX_VERSIONS) return { error: `at most ${MAX_VERSIONS} versions: create a new artifact` };
  const artifactId = current ? id : `a-${randomUUID().slice(0, 8)}`;
  const version = current ? current.versions.at(-1).version + 1 : 1;
  const mediaId = store.saveMedia({ chatId, mimeType: TYPES[kind], data, meta: { artifact: artifactId, version, name: `${artifactId}-v${version}.${EXTENSION[kind]}` } });
  const entry = { title: name, type: kind, versions: [...(current?.versions || []), { version, mediaId, bytes: data.length, at: new Date().toISOString() }] };
  store.setKv(key(chatId), { ...all, [artifactId]: entry });
  return { artifact: { id: artifactId, title: name, type: kind, version, mediaId, bytes: data.length } };
}

/** A chat's artifacts, newest first, each at its latest version (the chat's «آرتیفکت‌ها» panel). */
export function artifactRows(store, chatId) {
  const all = listArtifacts(store, chatId);
  return Object.entries(all)
    .map(([id, entry]) => {
      const last = entry.versions?.at(-1) || {};
      return { id, title: entry.title, type: entry.type, version: last.version || 1, mediaId: last.mediaId, bytes: last.bytes || 0, at: last.at || null };
    })
    .sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
}

// i18n-ignore-start: tool text for the model
export function artifactTool({ store, chatId }) {
  return {
    description:
      "Publish a self-contained page the person sees as a card in this chat and opens full screen (like Claude's artifacts): a report or dashboard, an interactive demo, a mockup, a diagram, a document. Use it when the result, or what you need them to look at, reads better as a page than as chat text; not for short answers, not for an existing file (show_media) or a running app (preview_start). " +
      "html: ONE complete file with inline CSS and JS; it runs sandboxed with no network (no CDN, fetch or external images) and cannot reach this app; Persian pages need dir=\"rtl\". " +
      "To change one use action update with its id (whole content, or edits): a new version of the same artifact, never a second artifact.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["create", "update"] },
        id: { type: "string", description: "update: the artifact's id from create." },
        title: { type: "string", description: "Short title in the person's language (required on create)." },
        type: { type: "string", enum: Object.keys(TYPES), description: "create only." },
        content: { type: "string", description: "The whole page or document." },
        edits: {
          type: "array",
          description: "update, instead of content: exact replacements in the last version.",
          items: { type: "object", properties: { find: { type: "string" }, replace: { type: "string" } }, required: ["find", "replace"], additionalProperties: false },
        },
      },
      required: ["action"],
      additionalProperties: false,
    },
    async execute(args) {
      const result = saveArtifact(store, chatId, args || {});
      return result.error ? reply(result.error, true) : reply(result);
    },
  };
}
// i18n-ignore-end

const attribute = (html) => html.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

// The card sizes itself to what the page draws: the page's lowest drawn edge, told to the outer page,
// which passes on only that number (and only from its own frame) to the chat.
const MEASURE = `<script>addEventListener("load",function(){var s=function(){var b=0,e=document.body.querySelectorAll("*");for(var i=0;i<e.length;i++)b=Math.max(b,e[i].getBoundingClientRect().bottom);if(b)parent.postMessage({griffinArtifactHeight:b+scrollY+(parseFloat(getComputedStyle(document.body).marginBottom)||0)},"*")};s();new ResizeObserver(s).observe(document.body)})</script>`;
const RELAY = `<script>addEventListener("message",function(e){if(e.source===document.querySelector("iframe").contentWindow)parent.postMessage({griffinArtifactHeight:Number(e.data&&e.data.griffinArtifactHeight)||0},"*")})</script>`;

/**
 * The page an HTML artifact is served as. Agent-written script runs in a sandboxed (opaque-origin)
 * frame inside a sandboxed outer page: no cookies, no app API, no requests (default-src 'none'), and
 * the outer page's frame-src 'none' also stops it from navigating itself to an outside address.
 * Not covered: WebRTC. No browser policy we can set reliably blocks it, so a script can still reach a
 * STUN/TURN server; the chat's own markdown images already reach outside, so this is no new class.
 */
export function artifactPage(html) {
  return {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "sandbox allow-scripts allow-modals; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "cache-control": "private, max-age=86400",
    },
    body: `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;height:100%;background:#fff}iframe{display:block;border:0;width:100%;height:100%}</style>${RELAY}<iframe sandbox="allow-scripts allow-modals" srcdoc="${attribute(html + MEASURE)}"></iframe>`,
  };
}
