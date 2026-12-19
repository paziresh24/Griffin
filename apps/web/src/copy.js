// Copy text to the clipboard, working on plain HTTP too (a LAN address has no
// navigator.clipboard): fall back to a temporary textarea and execCommand.
// Returns true when something was actually copied.
/**
 * On plain HTTP (an install opened by its LAN address) the browser has no navigator.clipboard, so the
 * copy buttons of libraries (Streamdown's code and table copy, assistant-ui) did nothing (audit 12-17).
 * Give the page one that uses the old textarea path. Called once at start (main.jsx).
 */
export function installClipboardFallback(nav = globalThis.navigator) {
  if (!nav || nav.clipboard?.writeText) return false;
  try {
    Object.defineProperty(nav, "clipboard", {
      configurable: true,
      value: {
        writeText: (value) => (legacyCopy(String(value ?? "")) ? Promise.resolve() : Promise.reject(new Error("copy failed"))),
        readText: () => Promise.reject(new Error("clipboard read needs https")),
        write: () => Promise.reject(new Error("clipboard write needs https")),
      },
    });
    return true;
  } catch {
    return false;
  }
}

function legacyCopy(value) {
  if (!value || typeof document === "undefined") return false;
  try {
    const area = document.createElement("textarea");
    area.value = value;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

export async function copyText(text) {
  const value = String(text ?? "");
  if (!value) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const area = document.createElement("textarea");
    area.value = value;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}
