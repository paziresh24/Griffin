// A regular expression written by a model or a person, run over file lines without letting a
// catastrophic pattern ((a+)+$, .*a.*a.*a on a long line) hold the server's one thread: the lines
// are tested inside a vm script with a timeout, which V8 interrupts even mid-backtrack (audit
// 2026-12: workspace_search ran `new RegExp(pattern)` straight on the event loop).
import vm from "node:vm";

const MAX_PATTERN = 1000;
const context = vm.createContext(Object.create(null));
const scan = new vm.Script(
  "(() => { const out = []; for (let i = 0; i < lines.length && out.length < max; i += 1) if (re.test(lines[i])) out.push(i); return out; })()",
);

export class SlowPatternError extends Error {
  constructor() {
    super("the pattern took too long on this text (catastrophic backtracking); use a simpler pattern or plain text");
    this.code = "SLOW_PATTERN";
  }
}

/** Compiles the pattern (throws on an invalid or over-long one); g/y are dropped so test() has no state. */
export function userRegex(pattern, flags = "") {
  const source = String(pattern ?? "");
  if (source.length > MAX_PATTERN) throw new Error(`pattern is longer than ${MAX_PATTERN} characters`);
  const re = new RegExp(source, String(flags || "").replace(/[gy]/g, ""));
  return {
    re,
    /** Indices of the lines that match, at most `max`; throws SlowPatternError past timeoutMs. */
    matchLines(lines, max = Infinity, timeoutMs = 1000) {
      context.re = re;
      context.lines = lines;
      context.max = max;
      try {
        return Array.from(scan.runInContext(context, { timeout: timeoutMs }));
      } catch (error) {
        if (error?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT") throw new SlowPatternError();
        throw error;
      } finally {
        context.re = null;
        context.lines = null;
      }
    },
  };
}
