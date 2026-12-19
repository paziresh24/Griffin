// The shared work case of a chat as RefChips shows it, from GET /api/chats/:id/case
// ({ workCase: { title, status, summary, links: [{ chat_id, chat_title, role }], entries: [{ id, body }] } }).
export function workCaseView(caseData, chatId) {
  const workCase = caseData?.workCase || null;
  if (!workCase) return { workCase: null, links: [], entries: [] };
  const links = (workCase.links || [])
    .filter((l) => l?.chat_id && l.chat_id !== chatId)
    .map((l) => ({ chatId: l.chat_id, title: l.chat_title || l.who || l.chat_id, role: l.role || "" }));
  const entries = (workCase.entries || [])
    .filter((e) => e?.body)
    .slice(-5)
    .map((e) => ({ id: e.id, text: e.body, by: e.author_label || "" }));
  return { workCase, links, entries };
}
