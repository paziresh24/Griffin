// One way for every button that asks the server something (audit 12-17, بخش ۱۰-ب: 35+ actions with no
// busy state and a silent `.catch(() => {})`): between the click and the answer the button shows it is
// working, a second click while busy does nothing, and a failure is said in a toast with a «دوباره» button
// that runs the same action again. Never a silent catch.
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { t } from "./i18n.js";

/** The text a failure shows: the server's own message when it gave one, else a plain line. */
export function actionError(error, fallback = null) {
  const status = error?.status;
  if (!status && (error instanceof TypeError || error?.name === "TypeError")) return t("ارتباط با سرور برقرار نشد.");
  const msg = String(error?.message || "").trim();
  if (fallback && (!msg || msg === "Error")) return fallback;
  return msg || fallback || t("انجام نشد.");
}

/**
 * Runs `fn(...args)`; on failure says so with a retry button (unless `quiet`), and resolves to
 * `{ ok, value, error }` — never throws, so a caller never needs its own catch.
 * `failText`: a short line naming what failed («ذخیره نشد»); the server's reason follows it.
 */
export async function runAction(fn, args = [], { failText = null, quiet = false, retry = true, okText = null, notify = toast } = {}) {
  try {
    const value = await fn(...args);
    if (okText) notify.success?.(typeof okText === "function" ? okText(value) : okText);
    return { ok: true, value };
  } catch (error) {
    if (!quiet && error?.name !== "AbortError") {
      const reason = actionError(error);
      const text = failText ? `${failText} — ${reason}` : reason;
      notify.error?.(text, retry ? { action: { label: t("دوباره"), onClick: () => runAction(fn, args, { failText, quiet, retry, okText, notify }) } } : undefined);
    }
    return { ok: false, error };
  }
}

/**
 * `const [run, busy] = useAction(fn, { failText })` — `busy` is true from the click to the answer
 * (the button shows a spinner and is disabled); a second `run` while busy is ignored.
 * `run` resolves to runAction's `{ ok, value, error }`.
 */
export function useAction(fn, options = {}) {
  const [busy, setBusy] = useState(false);
  const fnRef = useRef(fn);
  const optsRef = useRef(options);
  const inFlight = useRef(false);
  const alive = useRef(true);
  fnRef.current = fn;
  optsRef.current = options;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const run = useCallback(async (...args) => {
    if (inFlight.current) return { ok: false, skipped: true };
    inFlight.current = true;
    setBusy(true);
    try {
      return await runAction((...a) => fnRef.current(...a), args, optsRef.current);
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  }, []);
  return [run, busy];
}

/**
 * Like useAction, for a list where each row has its own button: `busyKey` is the key of the row
 * working now (or null). `run(key, ...args)`.
 */
export function useKeyedAction(fn, options = {}) {
  const [busyKey, setBusyKey] = useState(null);
  const fnRef = useRef(fn);
  const optsRef = useRef(options);
  const keys = useRef(new Set());
  fnRef.current = fn;
  optsRef.current = options;
  const run = useCallback(async (key, ...args) => {
    if (keys.current.has(key)) return { ok: false, skipped: true };
    keys.current.add(key);
    setBusyKey(key);
    try {
      return await runAction((...a) => fnRef.current(key, ...a), args, optsRef.current);
    } finally {
      keys.current.delete(key);
      setBusyKey((k) => (k === key ? null : k));
    }
  }, []);
  return [run, busyKey];
}
