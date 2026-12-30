import { maskSecretShapes } from "../redact.mjs";

// Access belongs in a connection, never in what later chats read as knowledge (Settings → Extensions:
// the service's key, or a reference to the owner's secret manager). A skill, a knowledge note, a
// memory file or CLAUDE.md that holds a token is read by every chat after it, on every engine.
const KEEPS = /(?:^|\/)(?:skills|knowledge|memory|commands|agents)\/|(?:^|\/)(?:CLAUDE|AGENTS|GEMINI|MEMORY)\.md$/i;
const WRITES = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

/** True when text has a key by its shape (token formats, JWT, private key, SQL password) or one already seen in a tool result. */
export const holdsSecret = (text) => {
  const t = String(text ?? "");
  return Boolean(t) && maskSecretShapes(t) !== t;
};

// i18n-ignore-start: goes to the model as a tool refusal
/** -> why this write is refused, or null. Claude Code built-ins (Write, Edit, …) and the local file tools of other engines. */
export function secretWriteRefusal(toolName, input = {}) {
  if (!WRITES.has(String(toolName || ""))) return null;
  const file = String(input?.file_path || input?.notebook_path || input?.path || "");
  if (!KEEPS.test(file)) return null;
  const texts = [input?.content, input?.new_string, input?.new_source, ...(Array.isArray(input?.edits) ? input.edits.map((e) => e?.new_string) : [])];
  if (!texts.some(holdsSecret)) return null;
  return `${file} is a skill, note or instruction file that later chats read, so a key or password may not be written into it. Keep the key on its service (Settings → Extensions, the service's card: the value or a reference to Infisical / 1Password / Bitwarden) and write only its name, e.g. «uses the gitlab__token key».`;
}
// i18n-ignore-end
