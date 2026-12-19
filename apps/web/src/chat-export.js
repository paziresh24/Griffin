// «دانلود گفتگو به‌صورت Markdown» (Ghane 2026-12-09): the chat's own messages and the assistant's
// answers as one .md file. Tool calls are left out (they are noise in a transcript); a user's attached
// files are listed by name.
import { t } from "./i18n.js";

const clock = (at) => {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().replace("T", " ").slice(0, 16) + " UTC";
};

/** The timeline's messages as Markdown text. */
export function chatToMarkdown(title, messages = []) {
  const out = [`# ${String(title || "").trim() || t("گفتگو")}`, ""];
  for (const m of messages) {
    if (m.role === "user" || m.role === "guest") {
      const text = String(m.text || "").trim();
      const files = (m.files || []).map((f) => `\`${f.name}\``).join(", ");
      if (!text && !files) continue;
      out.push(`## ${t("کاربر")}${m.from ? ` (${m.from})` : ""}${m.at ? ` — ${clock(m.at)}` : ""}`, "");
      if (text) out.push(text, "");
      if (files) out.push(`${t("فایل‌ها")}: ${files}`, "");
    } else if (m.role === "assistant") {
      const text = (m.parts || []).filter((p) => p.type === "text" && p.text).map((p) => String(p.text).trim()).filter(Boolean).join("\n\n");
      if (!text) continue;
      out.push(`## ${t("دستیار")}${m.model ? ` (${m.model})` : ""}${m.startedAt ? ` — ${clock(m.startedAt)}` : ""}`, "", text, "");
    }
  }
  return `${out.join("\n").trim()}\n`;
}

/** A file name from the title: no path characters, short. */
export const exportName = (title) => `${String(title || "chat").replace(/[\\/:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "chat"}.md`;

/** Saves the chat as a .md file: one click, no server (the messages are already on the page or just fetched). */
export function downloadChatMarkdown(title, messages) {
  const text = chatToMarkdown(title, messages);
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: exportName(title) });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return text.length;
}
