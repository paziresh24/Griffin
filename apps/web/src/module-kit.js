// What a module's own screen (modules/<id>/web/<view>.jsx, docs/modules.md) may use from the core:
// imported as "@griffin/module-kit". Everything else of the core web is not the module's to touch.

import { useModuleRows } from "./module-hooks.js";
export { useVisibleInterval } from "./module-hooks.js";
export { useAction, useKeyedAction } from "./action.js";
export { PageNavButton } from "./components/PageNav.jsx";
/** Copy text; works on a plain-HTTP LAN address too. Resolves true when it copied. */
export { copyText } from "./copy.js";
// A module's dialog closes with the phone's Back like the core's sheets (no dead history step).
export { useBackClose } from "./lib/back-stack.js";
/** The page language's direction, for a module's portalled dialog (it does not inherit the page's). */
export { isRtl } from "./i18n.js";
export { Switch } from "./components/Switch.jsx";
/** The one page frame every module page uses: same width, padding and vertical rhythm as the core pages. */
export const PAGE_SHELL = "mx-auto w-full max-w-4xl space-y-4 p-4 md:p-6";
import { api, navigate } from "./api.js";
import { actionOutcome } from "./modules.js";
import { readSetting, writeSetting } from "./brand.js";

export { readSetting, writeSetting } from "./brand.js";
export { clockLabel, exactTime } from "./elapsed.js";
export { toast } from "sonner";
export { api, navigate, useChats } from "./api.js";
export { textDir } from "./dir.js";

/** The page's rows from the module's source (the same data the list shows), with its filters. */
export const useRows = (moduleId, pageId, values, nonce) => useModuleRows(moduleId, pageId, values, nonce);

/**
 * Run one of the page's actions on a row. A chat it asks for is made through the ordinary chat API
 * (the owner's chat, every guard a chat has) and opened; the id comes back so the screen can find
 * it again. A message is returned as { message }. `open: false` makes the chat but leaves the person
 * on the page (the chat id still comes back, for a «open it» link).
 */
export async function runAction(moduleId, actionId, row, { open = true } = {}) {
  const outcome = actionOutcome(await api(`/api/modules/${moduleId}/actions/${actionId}`, { method: "POST", body: { row } }));
  if (outcome.kind === "chat") {
    // repo: the repository the new chat works in, when the action names one ("" = none); without it the chat gets the default repo.
    const repo = typeof outcome.chat.repo === "string" ? { repo: outcome.chat.repo } : {};
    const { chat } = await api("/api/chats", { method: "POST", body: { agent: outcome.chat.agent, title: outcome.chat.title, text: outcome.chat.text, module: moduleId, refs: outcome.chat.refs, folder: outcome.chat.folder, ...repo } });
    if (open) navigate(chat.id);
    return { chatId: chat.id };
  }
  return outcome.kind === "message" ? { message: outcome.message } : {};
}

/** One of the module's actions with any body, its answer as it is (a form's save, a draft, …). */
export const callAction = (moduleId, actionId, body = {}) => api(`/api/modules/${moduleId}/actions/${actionId}`, { method: "POST", body });

/** What this chat is about elsewhere (chat_refs): [{ kind, ref, title }]. */
export const chatRefs = (chatId) => api(`/api/chats/${encodeURIComponent(chatId)}/refs`).then((r) => r.refs || []);

/** For one kind: { ref: [{ id, title, archived, updatedAt }] } — the chats about each thing. */
export const chatsAbout = (kind) => api(`/api/chat-refs?kind=${encodeURIComponent(kind)}`).then((r) => r.refs || {});

/** Point a chat at things elsewhere. */
export const linkChat = (chatId, refs) => api(`/api/chats/${encodeURIComponent(chatId)}/refs`, { method: "POST", body: { refs } });

/** Take one ref off a chat. */
export const unlinkChat = (chatId, kind, ref) => api(`/api/chats/${encodeURIComponent(chatId)}/refs?kind=${encodeURIComponent(kind)}&ref=${encodeURIComponent(ref)}`, { method: "DELETE" });

/** Is this chat still there (not deleted)? An archived chat still opens. */
export async function chatExists(chatId) {
  try {
    await api(`/api/chats/${encodeURIComponent(chatId)}`);
    return true;
  } catch {
    return false;
  }
}

/** A small JSON memory per module in this browser (which chat explained which row, …). */
export function memory(moduleId, name) {
  const key = `griffin.module.${moduleId}.${name}`;
  return {
    read() {
      try {
        const value = JSON.parse(readSetting(key, "{}"));
        return value && typeof value === "object" ? value : {};
      } catch {
        return {};
      }
    },
    write(value) {
      writeSetting(key, JSON.stringify(value));
    },
  };
}
