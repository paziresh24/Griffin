import { TriggerError } from "./triggers.mjs";
import { tr } from "../i18n.mjs";
import { genv } from "../env.mjs";
import { isHeavyModel, modelHoldOn } from "../model-policy.mjs";

// Who a jobs write over HTTP is from, by the credential the request carried (auth.mjs ownerVia):
// the page's login cookie = "owner"; the owner token (a script, the CLI — or a job's Bash), or no
// credential at all (AUTH=off) = "unknown". An "unknown" write marks the job's writer "unknown",
// whatever it changed, and a run it starts is not the owner's.
export const requestWriter = (c) => (c?.get?.("ownerVia") === "cookie" ? "owner" : "unknown");

export const TOKEN_WRITE_NOTE =
  "Written with the token, not from the jobs page or a chat's jobs tools: this job's writer is \"unknown\", so it runs limited (no terminal, no file tools, every gated call refused). To give it the owner's tools, write it from the owner's chat with jobs_create / jobs_update instead of this API.";

export function jobRoutes(app, jobs, { targets = () => [] } = {}) {
  const fromPage = (c, input) => (requestWriter(c) === "owner" ? input : { ...input, promptChatId: "unknown" });
  // A write over the token (a chat's Bash calling the API, a script) leaves the job "unknown": it runs
  // limited, without the owner's tools. Said in the answer, so an agent that copied a curl switches to
  // jobs_create / jobs_update, which record its chat as the writer (2026-12-29: a chat built its jobs
  // with curl and then asked the owner to re-save them from the page).
  const tokenNote = (c) => (memberOf(c) || requestWriter(c) === "owner" ? {} : { note: TOKEN_WRITE_NOTE });
  const fail = (c, error) => (error instanceof TriggerError ? c.json({ error: error.message }, 400) : Promise.reject(error));

  // A signed-in member (centralized install) sees and runs only their own jobs, and delivers only to
  // their own messenger bots (targets({ userId })); the owner's Telegram and Bale chats are not theirs.
  const memberOf = (c) => c.get?.("authUser") || null;
  const keyOf = (t) => `${t?.integrationId}\u0000${t?.chat}`;
  const mine = (c, id) => {
    const job = jobs.get(id);
    if (!job) return null;
    const member = memberOf(c);
    return !member || job.userId === member.id ? job : null;
  };
  const memberInput = (input, member) => {
    const own = new Set(targets({ userId: member.id }).map(keyOf));
    const asked = Array.isArray(input.delivery?.targets) ? input.delivery.targets : [];
    return { ...input, delivery: { ...(input.delivery || {}), targets: asked.filter((t) => own.has(keyOf(t))) }, promptChatId: "unknown" };
  };

  // A model picked for the job: with MODEL_HOLD on a stronger one is asked for twice, as in a chat's picker (app.mjs PATCH /api/chats/:id).
  const unconfirmed = (input, current = null) => modelHoldOn(genv("MODEL_HOLD", "off")) && Boolean(input.model) && input.model !== current?.model && isHeavyModel(input.model) && !input.modelConfirmed;

  app.get("/api/jobs", (c) => {
    const member = memberOf(c);
    if (member) return c.json({ jobs: jobs.list({ userId: member.id }), kinds: jobs.kinds(), targets: targets({ userId: member.id }) });
    return c.json({ jobs: jobs.list(), kinds: jobs.kinds(), targets: targets() });
  });

  app.post("/api/jobs", async (c) => {
    try {
      const member = memberOf(c);
      const input = await body(c);
      if (unconfirmed(input)) return c.json({ error: "confirm_required", needs: ["model"] }, 409);
      const job = member ? jobs.create(memberInput(input, member), { userId: member.id }) : jobs.create(fromPage(c, input));
      return c.json({ job: jobs.view(job), ...tokenNote(c) }, 201);
    } catch (error) {
      return fail(c, error);
    }
  });

  app.patch("/api/jobs/:id", async (c) => {
    try {
      if (!mine(c, c.req.param("id"))) return c.json({ error: "not found" }, 404);
      const input = await body(c);
      if (unconfirmed(input, jobs.get(c.req.param("id")))) return c.json({ error: "confirm_required", needs: ["model"] }, 409);
      const job = jobs.update(c.req.param("id"), memberOf(c) ? memberInput(input, memberOf(c)) : fromPage(c, input));
      return job ? c.json({ job: jobs.view(job), ...tokenNote(c) }) : c.json({ error: "not found" }, 404);
    } catch (error) {
      return fail(c, error);
    }
  });

  app.delete("/api/jobs/:id", (c) => (mine(c, c.req.param("id")) && jobs.remove(c.req.param("id")) ? c.json({ ok: true }) : c.json({ error: "not found" }, 404)));

  app.get("/api/jobs/:id/runs", (c) => (mine(c, c.req.param("id")) ? c.json({ runs: jobs.runs(c.req.param("id"), 20) }) : c.json({ error: "not found" }, 404)));

  // Event jobs: the URL token is the credential, so this lives under /api/public/. Answers at once
  // (202); the run happens in the background. Only the job's listed fields reach the agent.
  app.post("/api/public/jobs/hook/:token", async (c) => {
    const job = jobs.byHookToken(c.req.param("token"));
    if (!job) return c.json({ error: "not found" }, 404);
    const raw = await c.req.text();
    if (raw.length > 256 * 1024) return c.json({ error: "too large" }, 413);
    let payload = {};
    try {
      payload = JSON.parse(raw);
    } catch {
      return c.json({ error: "bad json" }, 400);
    }
    const result = jobs.fire(job.id, payload && typeof payload === "object" ? payload : {});
    return c.json({ ok: true, ...(result || {}) }, 202);
  });

  // Fire now, without waiting for the answer: the UI follows the run in the job's history.
  app.post("/api/jobs/:id/run", (c) => {
    const id = c.req.param("id");
    if (!mine(c, id)) return c.json({ error: "not found" }, 404);
    if (jobs.isRunning(id)) return c.json({ error: tr("این جاب همین حالا در حال اجراست") }, 409);
    jobs.run(id, "manual", { by: requestWriter(c) }).catch(() => {});
    return c.json({ started: true }, 202);
  });
}

async function body(c) {
  try {
    const value = await c.req.json();
    if (!value || typeof value !== "object") return {};
    // The jobs page is the owner himself: a prompt set here is his (jobs/owner-jobs.mjs), and a
    // body cannot name another writer.
    const { promptChatId: _writer, modelConfirmed: _ok, confirm, ...rest } = value;
    return confirm === true ? { ...rest, modelConfirmed: true } : rest;
  } catch {
    return {};
  }
}
