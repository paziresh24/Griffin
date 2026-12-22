// Helpers for turning internal MCP / ToolSearch identifiers into readable labels without ugly prefixes.

const MCP_NAME = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/;
const LRI = "\u2066";
const PDI = "\u2069";

/** Wraps an ID/UUID in Unicode LTR isolate so it never scrambles next to Persian text. */
export function isolateBidi(value) {
  const text = String(value ?? "").trim();
  return text ? `${LRI}${text}${PDI}` : "";
}

/** Splits an MCP name like "mcp__griffin__preview_stop" into { server, tool }, or null. */
export function parseMcpToolName(name) {
  const m = String(name || "").match(MCP_NAME);
  return m ? { server: m[1], tool: m[2] } : null;
}

/** Resolves a tool's display meta from TOOLS, unwrapping mcp__<server>__<tool> prefixes cleanly. */
export function resolveToolMeta(toolName, toolsMap, fallbackIcon) {
  const raw = String(toolName || "");
  if (toolsMap[raw]) return toolsMap[raw];
  const mcp = parseMcpToolName(raw);
  if (mcp) {
    if (toolsMap[mcp.tool]) return toolsMap[mcp.tool];
    return { icon: fallbackIcon, label: `${mcp.server} · ${mcp.tool}` };
  }
  return { icon: fallbackIcon, label: raw };
}

/** Formats ToolSearch / tool_search query args so "select:mcp__griffin__preview_stop" reads naturally. */
export function formatToolQuery(query, toolsMap, sep = ", ") {
  const text = String(query || "").trim();
  if (!text) return "";
  if (/^select:/i.test(text)) {
    const names = text.slice(7).split(",").map((s) => s.trim()).filter(Boolean);
    if (names.length) {
      return names.map((name) => resolveToolMeta(name, toolsMap).label).join(sep);
    }
  }
  const mcp = parseMcpToolName(text);
  if (mcp) return resolveToolMeta(text, toolsMap).label;
  return text;
}
