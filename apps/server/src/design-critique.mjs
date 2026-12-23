import fs from "node:fs";
import path from "node:path";
import { lastCheckKey } from "./design-check.mjs";

// design_critique: the reviewer who did not build it (owner 2026-12-21: a builder grading its own screen
// passes everything). It gets ONLY the screenshots (the last design_check's, or images given), the brief and
// tokens if any, and the task as the owner typed it — read here from the chat, never the builder's summary
// of it — and scores a fixed checklist. index.mjs asks another vendor's model first (ask), the same
// vendor in a fresh context only when no other one answers.

export const DESIGN_CRITIQUE_TOOL = "design_critique";
export const CHECKLIST = [
  ["hierarchy", "one clear focal point per screen; heading levels and weight follow importance"],
  ["primary-action", "exactly one primary (filled) action per region; secondary actions look secondary"],
  ["spacing", "a consistent spacing rhythm; even insets inside cards, panels and buttons; nothing cramped or floating"],
  ["alignment", "edges line up on a grid; no near-miss offsets; text baselines align across columns"],
  ["type-scale", "a small set of font sizes and weights from one scale; readable line length and height"],
  ["colour", "restrained palette from the tokens; colour carries meaning, not decoration; dark theme deliberate, not inverted"],
  ["states", "empty, loading, error and selected/active states exist and look designed"],
  ["rtl-locale", "right-to-left mirrored correctly where the language is Persian/Arabic; Persian digits and punctuation in Persian text"],
  ["density", "no clutter: only what the task needs is on the screen; related things grouped"],
  ["meta-text", "no placeholder, lorem ipsum, debug labels, TODOs or notes-to-self on the deliverable"],
  ["consistency", "looks like the rest of the product: same components, radii, shadows, icon set"],
];
const SEVERITIES = ["blocking", "major", "minor"];
// Models known to read pictures. Griffin keeps no capability list per model, so anything else is not asked:
// a text-only model would "review" screenshots it never saw.
const VISION_MODEL = /claude|sonnet|opus|haiku|fable|gpt-4o|gpt-4\.1|gpt-5|\bo[34](-mini)?\b|gemini|vision|[-_]vl\b|\bvl[-_]|qwen[\d.]*-?vl|kimi-k2\.[5-9]|kimi-k3|glm-5\.4|glm-5\.3-flash|grok-4|llama-4|pixtral/i;
/** Does this helper engine's model take images? Claude's every model does; others by name. */
export const knownVision = (family, model) => family === "claude" || VISION_MODEL.test(String(model || ""));
const MAX_IMAGES = 6;

// i18n-ignore-start: prompt for the model
export function critiquePrompt({ task, brief = "", tokens = "", shots = [] }) {
  return [
    "You are an independent senior product designer reviewing screenshots of a UI someone else built. You did not build it and you owe the builder nothing: judge only what you see.",
    "",
    `The task, as the owner wrote it:\n"""\n${String(task || "(not given)").slice(0, 4000)}\n"""`,
    brief ? `\nProduct brief:\n"""\n${String(brief).slice(0, 6000)}\n"""` : "",
    tokens ? `\nDesign tokens:\n"""\n${String(tokens).slice(0, 4000)}\n"""` : "",
    `\nScreenshots, in order: ${shots.map((s, i) => `${i + 1}) ${s}`).join("; ") || "(attached)"}. Red outlines mark elements an automated check failed, orange ones warnings.`,
    "",
    "Score each checklist item 0-3 (3 = right) and list concrete findings. Checklist:",
    ...CHECKLIST.map(([id, what]) => `- ${id}: ${what}`),
    "",
    "A finding is objective when anyone measuring the screenshot would agree (misaligned edge, two primary buttons, clipped label, off-palette colour, lorem ipsum); taste is not objective.",
    "Severity: blocking = the task is not met or the screen is broken; major = clearly unprofessional; minor = polish.",
    'Answer with ONLY this JSON, no prose around it: {"scores":{"<item>":0-3,...},"findings":[{"item":"<checklist id>","severity":"blocking|major|minor","objective":true|false,"where":"<screenshot number and place>","detail":"<what is wrong and the fix>"}],"verdict":"<one sentence>"}',
  ].filter(Boolean).join("\n");
}
// i18n-ignore-end

/** The reviewer's JSON (fenced or bare); { raw } when it is not JSON. */
export function parseCritique(text) {
  const s = String(text || "");
  const body = /```(?:json)?\s*([\s\S]*?)```/.exec(s)?.[1] || s.slice(s.indexOf("{"), s.lastIndexOf("}") + 1);
  try {
    const value = JSON.parse(body);
    const findings = (Array.isArray(value.findings) ? value.findings : []).slice(0, 40).map((f) => ({
      item: String(f?.item || "other").slice(0, 40),
      severity: SEVERITIES.includes(f?.severity) ? f.severity : "minor",
      objective: f?.objective === true,
      where: String(f?.where || "").slice(0, 160),
      detail: String(f?.detail || "").slice(0, 600),
    }));
    return { scores: value.scores && typeof value.scores === "object" ? value.scores : {}, findings, verdict: String(value.verdict || "").slice(0, 400) };
  } catch {
    return { raw: s.slice(0, 6000) };
  }
}

/** The first line is read by the runner's design gate (design-gate.mjs CRITIQUE_LINE): keep its shape. */
export function critiqueReport(parsed, { reviewer, sameVendor }) {
  const by = `reviewer: ${reviewer} (${sameVendor ? "same vendor as this chat, fresh context — no other vendor answered" : "another vendor"})`;
  if (parsed.raw) return `design_critique: 0 blocking (unparsed answer) — ${by}\n\n${parsed.raw}`;
  const n = (sev) => parsed.findings.filter((f) => f.severity === sev).length;
  const rows = parsed.findings.map((f) => `- [${f.severity}${f.objective ? ", objective" : ""}] ${f.item} — ${f.where}: ${f.detail}`);
  const scores = Object.entries(parsed.scores).map(([k, v]) => `${k} ${v}/3`).join(" · ");
  return [
    `design_critique: ${n("blocking")} blocking, ${n("major")} major, ${n("minor")} minor — ${by}`,
    parsed.verdict ? `\n${parsed.verdict}` : "",
    scores ? `\nScores: ${scores}` : "",
    rows.length ? `\n${rows.join("\n")}` : "",
    parsed.findings.some((f) => f.objective && f.severity !== "minor") ? "\nFix every objective blocking/major finding, then run design_check and design_critique again." : "",
  ].filter(Boolean).join("\n");
}

/** The person's own words for this chat's current work: the last message the owner (or the member) typed. */
export function ownerTask(store, chatId) {
  const rows = store.db.prepare("SELECT id, data FROM chat_events WHERE chat_id = ? AND type = 'user' ORDER BY id DESC LIMIT 50").all(chatId);
  for (const row of rows) {
    try {
      const data = JSON.parse(row.data);
      if ((data?.ownerText || data?.typed) && data.text) return String(data.text);
    } catch {
      // a broken row: skip
    }
  }
  return "";
}

/**
 * design_critique for one chat. ask(prompt, images) → { text, reviewer, sameVendor } or null when no
 * engine can look at images; roots/outRoot: where images may come from.
 */
export function designCritiqueTool({ store, chatId, roots, outRoot, ask }) {
  const ok = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
  const fail = (error) => ({ isError: true, content: [{ type: "text", text: JSON.stringify({ error: String(error?.message || error) }) }] });
  return {
    description:
      "Independent design review: a model of another vendor (when one is set up) that did not build the work looks ONLY at the screenshots of the last design_check (or images you give), the product brief and tokens if any, and the owner's own task text, and scores a fixed checklist (hierarchy, one primary action per region, spacing, alignment, type scale, colour/tokens, states, RTL, density, meta text, consistency). Run it after design_check passes; fix every objective blocking/major finding and run both again. Do not paste your own summary of the work into brief — give the real brief or nothing.",
    inputSchema: {
      type: "object",
      properties: {
        images: { type: "array", items: { type: "string" }, description: "absolute PNG/JPEG paths; default: the last design_check's screenshots" },
        brief: { type: "string", description: "the product brief: its text, or an absolute path to it" },
        tokens: { type: "string", description: "absolute path of the tokens file" },
        task: { type: "string", description: "only when this chat has no message from the owner (a delegated task): the task as it was given" },
      },
      additionalProperties: false,
    },
    async execute(args) {
      try {
        // This chat's own screenshots folder (design-check.mjs writes <outRoot>/<chat>/<run>/), never another chat's.
        const allowed = [...(typeof roots === "function" ? roots() : roots), path.join(outRoot, String(chatId).replace(/[^\w-]/g, "_"))].map((r) => { try { return fs.realpathSync(r); } catch { return null; } }).filter(Boolean);
        const within = (file) => allowed.some((r) => file === r || file.startsWith(r + path.sep));
        const readInside = (p, max) => {
          const file = fs.realpathSync(path.resolve(String(p)));
          if (!within(file)) throw new Error(`${p} is outside the workspace`);
          return fs.readFileSync(file).subarray(0, max);
        };
        const paths = (Array.isArray(args?.images) && args.images.length ? args.images : store.getKv(lastCheckKey(chatId))?.shots || []).slice(0, MAX_IMAGES);
        if (!paths.length) return ok({ report: "design_critique: unavailable — no screenshots: run design_check on the page first (or pass images)." });
        // Within the providers' limit for one picture (5 MB of base64 at Anthropic): a bigger one is left out.
        const images = paths.map((p) => ({ data: readInside(p, 8 * 1024 * 1024).toString("base64"), mimeType: /\.jpe?g$/i.test(p) ? "image/jpeg" : "image/png" })).filter((i) => i.data.length <= 3_500_000);
        if (!images.length) return ok({ report: "design_critique: unavailable — the screenshots are too big to send to a model; run design_check with fewer or smaller viewports." });
        const brief = args?.brief ? (path.isAbsolute(String(args.brief)) && !/\n/.test(args.brief) ? readInside(args.brief, 60_000).toString("utf8") : String(args.brief)) : "";
        const tokens = args?.tokens ? readInside(args.tokens, 40_000).toString("utf8") : "";
        const task = ownerTask(store, chatId) || String(args?.task || "");
        const answer = await ask(critiquePrompt({ task, brief, tokens, shots: paths.map((p) => path.basename(p)) }), images);
        if (!answer?.text) return ok({ report: "design_critique: unavailable — no engine account that can look at images answered; say in your answer that the independent review did not run." });
        const parsed = parseCritique(answer.text);
        return ok({ report: critiqueReport(parsed, answer), ...parsed, reviewer: answer.reviewer, sameVendor: Boolean(answer.sameVendor) });
      } catch (error) {
        return fail(error);
      }
    },
  };
}
