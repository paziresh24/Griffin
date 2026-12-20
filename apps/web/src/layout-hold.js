// What is still loading inside a thread and takes its size when it arrives (a file's text, a chart):
// a chat that opens waits for it, up to a cap (Thread.jsx useSettle), before it shows — instead of
// drawing and then jumping by the size of what came late.
let pending = 0;

/** Call when such a load starts; call the returned function (any number of times) when it is done. */
export function holdLayout() {
  pending += 1;
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    pending -= 1;
  };
}

export const layoutPending = () => pending > 0;
