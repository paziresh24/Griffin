// Client headers a vendor requires from any request to its endpoint — including the small reads the UI
// makes before an engine is saved (the model list). OpenCode's gateway (opencode.ai/docs/go) wants a client
// User-Agent and one stable x-opencode-session per conversation; a request without the session id is refused
// with «MissingSessionID» (2026-12-15: adding an OpenCode Go key failed on the model-list probe, while the
// chat path — which sends both — worked).
import { randomUUID } from "node:crypto";

const OPENCODE = /^https?:\/\/(?:[a-z0-9-]+\.)*opencode\.ai(?:\/|$)/i;

/** Headers for one request to a preset's endpoint. `sessionId` keeps the id stable across a conversation. */
export function clientHeadersFor(preset = null, baseUrl = "", sessionId = "") {
  const headers = { ...(preset?.headers || {}) };
  const opencode = OPENCODE.test(String(baseUrl || ""));
  if (opencode && !headers["user-agent"]) headers["user-agent"] = "griffin/1.0";
  const name = preset?.sessionHeader || (opencode ? "x-opencode-session" : "");
  if (name) headers[name] = String(sessionId || `griffin-probe-${randomUUID().slice(0, 8)}`);
  return headers;
}
