// Who besides the owner may use one of his MCP servers or installed skills (Settings → MCP servers,
// «چه کسی استفاده کند»). Kept in Griffin's own kv, keyed by server name / skill folder — never in
// ~/.claude.json, whose schema is Claude Code's. No entry = «فقط من» (the owner alone, as before).
// A shared MCP server is used with the owner's credentials: Griffin's own process makes every call
// (mcp-client-tools.mjs), so a member never holds the secret. A shared skill is read through the
// `skill` tool (skills.mjs), on every engine.

export const SHARE_LEVELS = ["owner", "admins", "members"];
// Viewers only read: no level reaches them.
const REACH = { admins: ["admin"], members: ["admin", "member"] };

function createSharing(store, key) {
  const read = () => {
    const v = store.getKv(key);
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  };
  const write = (map) => (Object.keys(map).length ? store.setKv(key, map) : store.deleteKv(key));
  const levelOf = (name) => {
    const v = read()[name];
    return SHARE_LEVELS.includes(v) ? v : "owner";
  };
  return {
    levelOf,
    set(name, level) {
      if (!SHARE_LEVELS.includes(level)) throw new Error(`share: one of ${SHARE_LEVELS.join(", ")}`);
      const { [name]: _old, ...rest } = read();
      write(level === "owner" ? rest : { ...rest, [name]: level });
      return level;
    },
    // A removed or renamed server takes its setting with it: a new server of the same name starts owner-only.
    drop(name) {
      const map = read();
      if (!(name in map)) return false;
      delete map[name];
      write(map);
      return true;
    },
    /** The items ({ name }) an app user of `role` may use, out of all there are; settings of items gone are dropped. */
    forRole(role, items = []) {
      const map = read();
      const names = new Set(items.map((s) => s.name));
      const stale = Object.keys(map).filter((n) => !names.has(n));
      if (stale.length) write(Object.fromEntries(Object.entries(map).filter(([n]) => names.has(n))));
      return items.filter((s) => REACH[map[s.name]]?.includes(role));
    },
  };
}

export const mcpSharing = (store) => createSharing(store, "mcp-share");
export const skillSharing = (store) => createSharing(store, "skill-share");
