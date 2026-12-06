import { AGY_LICENSE_TEXT } from "../engine-state.mjs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  ACP_SETTLE,
  acpDirs,
  acpEnv,
  connectionFor as coreConnectionFor,
  createAcpAuth,
  createAcpConnection,
  createAcpProvider,
  newSettleWatch,
  permissionOutcome,
  promptUsage,
  resolveAcpBinary,
  stopConnection as coreStopConnection,
  versionAtLeast as coreVersionAtLeast,
} from "./acp-core.mjs";

// A Google Antigravity subscription through Google's own CLI in Agent Client Protocol mode (`agy acp`)
// instead of Griffin calling Cloud Code with the app's OAuth client. The ACP machinery is acp-core.mjs;
// this file is the Antigravity flavor, ported from T3 Code's `isAntigravityCli` flavor:
//   sign-in   `agy acp --login`: prints a Google link, reads the pasted code or page address on stdin
//   a turn    agy settles session/prompt early (replies end with usage_update, tools may run on), so the
//             core holds the turn until quiet; it freezes its tool list per turn, so many tools go
//             through tool_search / tool_call; PromptResponse.usage has agy 1.5's meaning
// Needs agy >= 1.5.1 (older runtimes serve only allow-listed editors).

export const AGY_MIN_VERSION = [1, 5, 1];
export const DEFAULT_AGY_MODEL = "gemini-4-hydrogen";
export const AGY_MODELS = [{ id: DEFAULT_AGY_MODEL, name: "Gemini 4 Hydrogen", label: "Gemini 4 Hydrogen" }];
export const AGY_SETTLE = ACP_SETTLE;
export const AGY_ACCESS_BLOCKED = /violation of terms|service has been disabled in this account|account (?:has been )?(?:suspended|disabled|banned)|appeal to continue/i;
const AGY_AUTH = new RegExp(`authentication required|not signed in|unauthenticated|verify your account|\\b401\\b|${AGY_ACCESS_BLOCKED.source}|${AGY_LICENSE_TEXT.source}`, "i");

export const AGY_FLAVOR = {
  key: "agy",
  label: "Antigravity",
  plan: "antigravity",
  mode: "agy-acp",
  stateDir: "agy-accounts",
  binary: { env: "GRIFFIN_AGY_BIN", name: "agy", fallbacks: [path.join(os.homedir(), ".local", "bin", "agy")] },
  installHint: "curl -fsSL https://antigravity.google/cli/install.sh | bash یا GRIFFIN_AGY_BIN.",
  // agy keeps its state under HOME (--app-data-dir must be relative to it), so the per-account HOME is the isolation.
  args: (extra = []) => ["acp", ...extra, "--disable-telemetry"],
  minVersion: AGY_MIN_VERSION,
  authMethodId: "oauth-personal",
  models: AGY_MODELS,
  liveModels: true,
  authText: AGY_AUTH,
  licenseText: AGY_LICENSE_TEXT,
  defaultModel: DEFAULT_AGY_MODEL,
  notSignedIn: "این حساب هنوز وارد نشده؛ «ورود با Google» را بزنید.",
  login: { args: ["--login"], linkRe: /https:\/\/accounts\.google\.com\/\S+/ },
  proxyMinTools: 12,
  // The agent appends our rules to its own system prompt when it says it can.
  sessionMeta: (rules, info) => (info ? { antigravity: { systemPrompt: { append: rules } } } : null),
};

export const agyDirs = (id, env = process.env) => acpDirs(AGY_FLAVOR, id, env);
export const resolveAgyBinary = (opts) => resolveAcpBinary(AGY_FLAVOR, opts);
export const agyEnv = (id, egress = null, env = process.env) => acpEnv(AGY_FLAVOR, id, egress, env);
export const agyArgs = (_id, extra = []) => AGY_FLAVOR.args(extra);
export const versionAtLeast = (version, min = AGY_MIN_VERSION) => coreVersionAtLeast(version, min);
export const connectionFor = (id, opts) => coreConnectionFor(AGY_FLAVOR, id, opts);
export const stopConnection = (id) => coreStopConnection(AGY_FLAVOR, id);
export const createAgyAuth = (opts) => createAcpAuth(AGY_FLAVOR, opts);
export function createAgyAcpProvider(opts) {
  const provider = createAcpProvider(AGY_FLAVOR, opts);
  return {
    ...provider,
    async listModels() {
      const models = await provider.listModels();
      return models.map((m) => /^gemini-[0-3](?:\.|-|$)/i.test(m.id) ? { ...m, more: true } : m);
    },
    async usage() {
      // ACP token counts describe a turn or its context. agy exposes model quotas in its interactive /usage panel.
      return { quotaUnavailable: true, windows: [] };
    },
    async probe({ timeoutMs = 30_000 } = {}) {
      const { id, dataDir, egress, binary, spawnImpl, env = process.env } = opts;
      const runEnv = { ...env, ...(dataDir ? { GRIFFIN_DATA: dataDir } : {}) };
      const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "griffin-agy-check-"));
      const conn = createAcpConnection({
        flavor: AGY_FLAVOR,
        bin: resolveAgyBinary({ customBin: binary, env }),
        env: agyEnv(id, egress, runEnv),
        args: agyArgs(id),
        spawnImpl,
        requestTimeoutMs: timeoutMs,
        onRequest: () => ({ outcome: { outcome: "cancelled" } }),
      });
      const stopAt = Date.now() + timeoutMs;
      const timer = setTimeout(() => conn.stop(), timeoutMs);
      let sessionId;
      let replied = false;
      const off = conn.onNotification(({ method, params }) => {
        if (method === "session/update" && params?.sessionId === sessionId &&
            params.update?.sessionUpdate === "agent_message_chunk" && params.update.content?.text?.trim()) replied = true;
      });
      try {
        await conn.ensure();
        await conn.request("authenticate", { methodId: AGY_FLAVOR.authMethodId });
        const made = await conn.request("session/new", { cwd, mcpServers: [] });
        sessionId = made?.sessionId;
        if (!sessionId) return { ok: false, detail: "agy session did not start" };
        const result = await conn.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "Reply with only the word OK. Do not use any tools." }] });
        // agy may send the text after resolving session/prompt.
        const replyDeadline = Math.min(stopAt, Date.now() + 3_000);
        while (!replied && result?.stopReason === "end_turn" && Date.now() < replyDeadline) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        if (replied && result?.stopReason === "end_turn") return {
          ok: true, status: 200,
          model: made.models?.currentModelId ?? made.configOptions?.find((o) => o.category === "model")?.currentValue,
        };
        return { ok: false, detail: "agy returned no reply" };
      } catch (error) {
        const detail = Date.now() >= stopAt ? "timeout" : String(error?.message || error);
        return { ok: false, status: AGY_AUTH.test(detail) ? 401 : 0, detail };
      } finally {
        clearTimeout(timer);
        off();
        conn.stop();
        await fs.rm(cwd, { recursive: true, force: true });
      }
    },
  };
}

export { createAcpConnection, newSettleWatch, permissionOutcome, promptUsage };
