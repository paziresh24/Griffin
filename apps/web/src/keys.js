// Esc stops the running turn, unless something else on screen owns that Esc: an open dialog or
// menu, the «/» list, or an IME still composing.
// `composer`: the event comes from the chat's own box, where Esc is Stop too.
export function escCancels(event, { running = false, layerOpen = false, slashOpen = false, composer = false } = {}) {
  if (event?.key !== "Escape" || event.defaultPrevented || event.isComposing) return false;
  // Typing in a field (the ask card's answer box, a search box): Esc is that field's, not Stop —
  // stopping there would cancel the very run waiting for the answer.
  if (!composer && event.target?.closest?.("input, textarea, select, [contenteditable=''], [contenteditable='true'], .quote-edit")) return false;
  return Boolean(running && !layerOpen && !slashOpen);
}

// One Esc stopped a whole run, often by accident (audit 12-17: closing a popup, leaving a field).
// Now the first Esc only arms; a second within the window stops. press() -> "arm" | "stop".
export const ESC_STOP_WINDOW_MS = 1_500;
export function createEscArm(windowMs = ESC_STOP_WINDOW_MS) {
  let armedAt = -Infinity;
  return {
    press(now = Date.now()) {
      if (now - armedAt <= windowMs) {
        armedAt = -Infinity;
        return "stop";
      }
      armedAt = now;
      return "arm";
    },
    reset() {
      armedAt = -Infinity;
    },
  };
}
