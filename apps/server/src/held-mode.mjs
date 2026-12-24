// A chat that holds someone else's words cannot run «بدون پرسیدن»/«خودکار» (ownerBypass in index.mjs), so
// its mode really moves to «دستی» and the menu says so, with the way back (owner 2026-12-06). After the
// person has set the mode himself (mode-user:) it never moves by itself again.
const FREE = ["agent", "auto"];
const autoKey = (id) => `mode-auto:${id}`;

export function createHeldMode({ store, heldReason }) {
  const move = (chat, mode) => {
    store.updateChat(chat.id, { mode });
    store.bus?.emit?.("chats", { type: "live", chatId: chat.id });
    return store.getChat(chat.id);
  };
  // The mode his yes gives back, or null when Griffin did not move this chat (or he moved it since).
  const back = (chatId) => {
    const from = store.getKv(autoKey(chatId))?.from;
    return FREE.includes(from) && store.getChat(chatId)?.mode === "ask" ? from : null;
  };
  return {
    back,
    // «بدون پرسیدن» as it is this moment, not as the turn started; the mode is the root chat's.
    askFree: (chatId, rootChatId = chatId) => store.getChat(rootChatId)?.mode === "agent" && !heldReason(chatId),
    settle(chat) {
      if (!chat || (chat.caller || "owner") !== "owner") return chat;
      const mode = chat.mode || "agent";
      if (!FREE.includes(mode) || store.getKv(`mode-user:${chat.id}`)) return chat;
      const why = heldReason(chat.id);
      if (!why) return chat;
      store.setKv(autoKey(chat.id), { from: mode, why, at: new Date().toISOString() });
      return move(chat, "ask");
    },
    // His yes for the shell ends the automatic «دستی» too. Without it the shell came back but every command
    // and file write still asked him (2026-12-24: 32 cards in one morning). mode-user: stays unset, so new
    // words from someone else move the chat to «دستی» again.
    release(chatId) {
      const mode = back(chatId);
      if (!mode) return null;
      store.deleteKv(autoKey(chatId));
      return move(store.getChat(chatId), mode);
    },
  };
}
