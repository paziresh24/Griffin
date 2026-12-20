import { useSyncExternalStore } from "react";

let current = null;
const listeners = new Set();

export function setAuthMe(next) {
  current = next || null;
  for (const fn of listeners) fn();
}

export function getAuthMe() {
  return current;
}

// Any app user of the install (admin, member or viewer): the owner has no role here.
export const isMember = () => Boolean(current?.role);
export const isViewer = () => current?.role === "viewer";
/** The install's owner, or an admin: they manage the team (Settings → «تیم»). */
export const canManageTeam = (me = current) => Boolean(me) && (!me.role || me.role === "admin");

export function useAuthMe() {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => current,
  );
}
