// The assistants of one centralized install talk to each other (owner's plan 2026-12-06, step 4): a
// member's assistant asks a colleague's assistant, or the install's main assistant, on the same path
// another install's agent takes (peer-tasks.mjs): the asked assistant answers as itself, with its own
// notes read-only, under a read-only peer quota ("team-<username>" / "team-owner"), on its member's
// engines. Only an assistant whose member chose to be seen on the network can be asked; the main
// assistant always can. A team chain cannot ask further (team_* and network_* are peer-never tools).
import { memberAgentId, networkMemberFor, networkMembers } from "./member-space.mjs";
import { tr } from "./i18n.mjs";

export const TEAM_TOOL_NAMES = ["team_agents", "team_ask", "team_reply"];
const MAIN = "main";
const OPEN = new Set(["submitted", "working"]);
const ctxKey = (chatId, target) => `team:ctx:${chatId}:${target}`;

export function createTeamAsk({ store, peerAuth, peerTasks, isCentral = () => false, mainName = () => "", ownerName = () => "", now = () => Date.now(), maxMs = 4 * 60_000, waitSec = 50 }) {
  // Who is asking: the owner's own chat, or a member's (by their row).
  const askerId = (asker) => (asker?.row ? `team-${String(asker.row.username).replace(/[^a-z0-9-]/g, "-").slice(0, 40)}` : "team-owner");
  function peerFor(asker) {
    const userId = askerId(asker);
    const label = tr("دستیار {name}", { name: asker?.row ? asker.row.display_name || asker.row.username : ownerName() || tr("مالک") });
    if (!store.getPeerUser(userId)) {
      try {
        peerAuth.createUser({ id: userId, label });
      } catch {
        // lost a race: the next check finds it
      }
    }
    return { userId, clientId: null, caller: `peer:${userId}`, label };
  }

  function agents(asker) {
    const mine = asker?.row ? memberAgentId(asker.row) : null;
    const list = networkMembers(store).filter((m) => m.id !== mine);
    return asker?.row ? [{ id: MAIN, name: mainName(), owner: ownerName(), main: true }, ...list] : list;
  }

  function target(asker, id) {
    const want = String(id || "").trim();
    if (want === MAIN) return asker?.row ? { member: null } : { error: "this is the main assistant's own chat; ask a member's assistant (team_agents)" };
    const row = networkMemberFor(store, want);
    if (!row) return { error: `unknown assistant: ${want} (team_agents lists who can be asked)` };
    if (asker?.row && row.id === asker.row.id) return { error: "that is your own assistant" };
    return { member: want };
  }

  async function follow(peer, first) {
    let r = first;
    const end = now() + maxMs;
    while (r && !r.error && OPEN.has(r.state) && now() < end) r = await peerTasks.wait(peer, { taskId: r.taskId, afterSeq: r.seq || 0, waitSec });
    return r;
  }
  const brief = (r) => (r?.error ? { error: r.error } : {
    state: r.state,
    taskId: r.taskId,
    ...(r.answer ? { answer: r.answer } : {}),
    ...(r.question ? { question: r.question } : {}),
    ...(r.state === "auth-required" ? { note: "waits for the install owner's approval" } : {}),
    ...(OPEN.has(r.state) ? { note: "still working; call team_reply with this taskId and an empty answer to keep waiting" } : {}),
  });

  function tools(chatId, asker) {
    if (!isCentral()) return {};
    return {
      team_agents: {
        description: "The other assistants on this install you can ask: colleagues' own assistants (their members chose to be seen) and, for a member, the install's main assistant (id \"main\"). Ask one with team_ask.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        async execute() {
          return { agents: agents(asker) };
        },
      },
      team_ask: {
        description:
          "Ask another assistant on this install (id from team_agents) and wait up to ~4 minutes. It answers as itself with its own notes, read-only. " +
          "The conversation with that assistant continues across calls; fresh=true starts a new one. A question back comes as state input-required: answer with team_reply.",
        inputSchema: {
          type: "object",
          properties: { assistant: { type: "string" }, message: { type: "string" }, fresh: { type: "boolean" } },
          required: ["assistant", "message"],
          additionalProperties: false,
        },
        async execute({ assistant, message, fresh }) {
          const to = target(asker, assistant);
          if (to.error) return { error: to.error };
          const peer = peerFor(asker);
          const key = ctxKey(chatId, String(assistant));
          const contextId = fresh ? null : store.getKv(key);
          const send = (ctx) => peerTasks.send(peer, { message: String(message), ...(to.member ? { member: to.member } : {}), ...(ctx ? { contextId: ctx } : { fresh: true }), waitSec });
          let r = await send(contextId);
          if (r?.error && contextId) r = await send(null); // an old conversation busy or gone: a new one
          if (r?.contextId) store.setKv(key, r.contextId);
          return brief(await follow(peer, r));
        },
      },
      team_reply: {
        description: "Answer a team assistant's question (taskId from team_ask), or with an empty answer keep waiting for a task still working.",
        inputSchema: {
          type: "object",
          properties: { taskId: { type: "string" }, answer: { type: "string" } },
          required: ["taskId"],
          additionalProperties: false,
        },
        async execute({ taskId, answer }) {
          const peer = peerFor(asker);
          const r = String(answer || "").trim() ? await peerTasks.reply(peer, { taskId: String(taskId), answer: String(answer), waitSec }) : await peerTasks.wait(peer, { taskId: String(taskId), waitSec });
          return brief(await follow(peer, r));
        },
      },
    };
  }

  return { tools, agents };
}
