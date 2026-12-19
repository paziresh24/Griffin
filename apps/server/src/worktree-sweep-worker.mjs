// The startup worktree sweep runs here, off the server's event loop: every git command is a child
// process and on .46 hundreds of them in a row stalled requests for minutes (2026-12-17).
import { parentPort, workerData } from "node:worker_threads";
import { sweepChatWorktrees, staleTreeChats } from "./worktrees.mjs";

const { reposRoot, states, own, rows } = workerData || {};
const stateMap = new Map(states || []);
const ownSet = new Set(own || []);
const chatState = (id8, prefix) => stateMap.get(id8) || (stateMap.size > 0 && ownSet.has(prefix) && prefix !== "karsara" ? "deleted" : "unknown");

(async () => {
  const results = await sweepChatWorktrees({ reposRoot, chatState });
  const removed = results.filter((r) => r.action === "removed").map((r) => ({ dir: r.dir, reason: r.reason }));
  const stale = await staleTreeChats({ reposRoot, rows: rows || [] });
  parentPort.postMessage({ removed, stale });
})().catch((error) => parentPort.postMessage({ error: String(error?.message || error) }));
