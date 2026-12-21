import { Agent, Cursor } from "@cursor/sdk";
// «account:model» as Griffin writes a model of a given account (ids.mjs splitModel, without its registry check).
const ACCOUNT_MODEL = /^((?:cursor|claude|openai|qoder|opencode)(?:-[a-z0-9]{1,24})?):(.+)$/;
const splitModel = (id) => {
  const m = String(id || "").match(ACCOUNT_MODEL);
  return m ? { provider: m[1], model: m[2] } : null;
};

export const PROVIDER_CURSOR = "cursor";

export function createCursorProvider({
  apiKey,
  defaultModel = "auto",
  builtinTools,
} = {}) {
  return {
    id: PROVIDER_CURSOR,
    defaultModel,
    async listModels() {
      if (!apiKey) return [];
      const list = await Cursor.models.list({ apiKey });
      return list.map((m) => ({
        id: m.id,
        name: m.displayName || m.name || m.id,
        provider: PROVIDER_CURSOR,
      }));
    },
    async health() {
      if (!apiKey) return { ok: false, error: "no cursor api key" };
      const started = Date.now();
      try {
        const response = await fetch("https://api.cursor.com/", {
          method: "HEAD",
          signal: AbortSignal.timeout(8_000),
        });
        return { ok: true, status: response.status, ms: Date.now() - started };
      } catch (error) {
        return {
          ok: false,
          error: error?.name === "TimeoutError" ? "timeout" : String(error?.cause?.code || error?.message),
          ms: Date.now() - started,
        };
      }
    },
    create(options) {
      return Agent.create(toCursorOptions(options, { apiKey, defaultModel, builtinTools }));
    },
    resume(agentId, options) {
      return Agent.resume(agentId, toCursorOptions(options, { apiKey, defaultModel, builtinTools }));
    },
    async clearStuck(agentId, options) {
      if (!agentId) return { cancelled: 0 };
      const listed = await Agent.listRuns(agentId, {
        runtime: "local",
        cwd: options?.cwd,
        limit: 20,
      }).catch(() => ({ items: [] }));
      let cancelled = 0;
      for (const run of listed.items || []) {
        if (String(run.status || "").toLowerCase() !== "running") continue;
        await Agent.cancelRun(run.id, { runtime: "local", cwd: options?.cwd }).catch(() => {});
        cancelled += 1;
      }
      return { cancelled };
    },
  };
}

// The model Cursor is asked for. A Griffin «account:model» id is stripped to the model when the account is a
// Cursor one; a model of another account (a pinned chat or job moved here on fallback: «Cannot use this model:
// openai-kimicode:kimi-code/k3.1-pro») is not a Cursor model at all, so the account's default runs instead.
export function cursorModelId(model, defaultModel = "auto") {
  const raw = String((typeof model === "string" ? model : model?.id) || "").trim();
  const fallback = String(defaultModel || "auto");
  const fallbackId = splitModel(fallback)?.model || fallback;
  if (!raw) return fallbackId;
  const split = splitModel(raw);
  if (!split) return raw;
  return split.provider === PROVIDER_CURSOR || split.provider.startsWith(`${PROVIDER_CURSOR}-`) ? split.model : fallbackId;
}

const asText = (value) => {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
};
const errorText = (error) => (error instanceof Error ? error.message : typeof error === "string" ? error : asText(error?.message ?? error?.error ?? error));

// What a Griffin tool returned, in a shape the Cursor SDK carries intact. The SDK passes a content block's text
// and a thrown non-Error through String(): a tool answering { content: [{ type: "text", text: {…} }] } or throwing
// a plain object reached the model as «[object Object]» (every such call failed).
export function cursorToolResult(result) {
  if (result && typeof result === "object" && !Array.isArray(result) && Array.isArray(result.content)) {
    const content = result.content.map((block) => {
      if (block?.type === "image" && typeof block.data === "string") return { type: "image", data: block.data, ...(block.mimeType ? { mimeType: String(block.mimeType) } : {}) };
      if (block?.type === "text") return { type: "text", text: asText(block.text) };
      return { type: "text", text: asText(block) };
    });
    return { content, ...(result.isError ? { isError: true } : {}) };
  }
  return asText(result);
}

/** Griffin's tools wrapped for the Cursor SDK: plain-text results, errors with a readable message. */
export function cursorCustomTools(tools) {
  if (!tools || typeof tools !== "object") return tools;
  const out = {};
  for (const [name, def] of Object.entries(tools)) {
    if (!def || typeof def.execute !== "function") {
      out[name] = def;
      continue;
    }
    out[name] = {
      ...def,
      async execute(args, context) {
        try {
          return cursorToolResult(await def.execute(args || {}, context));
        } catch (error) {
          throw new Error(errorText(error) || "tool failed");
        }
      },
    };
  }
  return out;
}

export function toCursorOptions(options = {}, { apiKey, defaultModel, builtinTools }) {
  return {
    apiKey,
    model: { id: cursorModelId(options.model, defaultModel) },
    tools: options.griffinToolsOnly ? ["mcp"] : builtinTools,
    local: {
      cwd: options.cwd,
      settingSources: options.settingSources || ["project"],
      useHttp1ForAgent: true,
      customTools: cursorCustomTools(options.customTools),
    },
  };
}
