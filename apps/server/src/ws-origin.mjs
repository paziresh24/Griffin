// Cross-site WebSocket hijacking guard (audit 2026-12, Medium: no Origin check on the live-browser,
// browser-view, phone-bridge and preview sockets). A browser always sends Origin on a WebSocket; a
// page on another site may open one to this app (the cookie, or a ticket leaked into a URL, rides
// along). An upgrade whose Origin names another host than the one it was sent to is refused. No
// Origin (a script, curl) is left to the ticket / token checks each socket already does.

const hostName = (value) => String(value || "").split(",")[0].trim().toLowerCase().replace(/:\d+$/, "").replace(/^\[|\]$/g, "");

/** True when the upgrade carries no Origin, or an Origin on the same host the request was sent to. */
export function sameOriginUpgrade(headers = {}) {
  const origin = headers.origin;
  if (!origin) return true;
  let originHost;
  try {
    originHost = new URL(String(origin)).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    return false;
  }
  const asked = [hostName(headers.host), hostName(headers["x-forwarded-host"])].filter(Boolean);
  return asked.includes(originHost);
}

/** Ends the socket with 403 when the Origin is foreign; true when it did. */
export function refuseForeignOrigin(req, socket) {
  if (sameOriginUpgrade(req?.headers || {})) return false;
  socket.end("HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n");
  return true;
}
