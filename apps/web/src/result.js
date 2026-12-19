// Tool results arrive in SDK shape. Custom (broker/app) tools return MCP content: the first text
// part is a JSON summary for the UI; later parts are for the model (the file's text, an image).
// Only the first JSON part is parsed; joining the parts would break the JSON.
//
// An ACP agent (Antigravity) hands a tool's MCP result back as ONE text: the content array itself,
// JSON-stringified («[{"type":"text","text":"{\"media\":…}"}]»). Left wrapped, show_media drew a wall of
// text instead of the file (owner, 2026-12-15). unwrapMcpContent() opens that one layer.
const mcpRow = (row) => Boolean(row) && typeof row === "object" && (row.type === "text" || row.type === "image" || row.type === "resource");
export function unwrapMcpContent(value) {
  if (Array.isArray(value) && value.length && value.every(mcpRow)) return value.map((row) => (typeof row.text === "string" ? row.text : "")).filter(Boolean);
  return null;
}

export function unwrapResult(part) {
  if (part.status === "running") return { result: undefined, isError: false };
  if (part.status === "cancelled") return { result: { cancelled: true }, isError: false };
  const raw = part.result;
  if (!raw) return { result: null, isError: part.status !== "success" };
  // Claude's own tools (Bash exit≠0, Read…) fail with the text in value, not error.message.
  if (raw.status === "error") return { result: { error: raw.error?.message || (typeof raw.value === "string" && raw.value) || "error" }, isError: true };
  const value = raw.value ?? raw;
  // The openai provider stored plain-string values before 2026-09-28; parse them so old chats
  // still render (a stringified {"chartId"} left every chart card an empty box).
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object") return { result: parsed, isError: false };
    } catch {
      /* not JSON */
    }
    return { result: { text: value }, isError: false };
  }
  if (Array.isArray(value?.content)) {
    const isError = Boolean(value.isError);
    // SDK delivers MCP text content as { text: { text } } (no "type"); tests/demo use { type, text }.
    const texts = value.content
      .map((c) => (typeof c.text === "string" ? c.text : typeof c.text?.text === "string" ? c.text.text : null))
      .filter((t) => t !== null);
    for (const [index, text] of texts.entries()) {
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === "object") {
          const extra = texts.filter((_, i) => i !== index).join("\n");
          const inner = unwrapMcpContent(parsed);
          if (inner) {
            for (const row of inner) {
              try {
                const inside = JSON.parse(row);
                if (inside && typeof inside === "object") return { result: extra ? { ...inside, modelText: extra } : inside, isError };
              } catch {
                // keep looking
              }
            }
            return { result: { text: inner.join("\n") }, isError };
          }
          return { result: extra ? { ...parsed, modelText: extra } : parsed, isError };
        }
      } catch {
        // not JSON; try the next part
      }
    }
    return { result: { text: texts.join("") }, isError };
  }
  return { result: value, isError: false };
}
