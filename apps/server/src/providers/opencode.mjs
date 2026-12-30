import { randomUUID } from "node:crypto";
import { spawn as nodeSpawn, execFile as nodeExecFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { promisify } from "node:util";
import { createOpenAIProvider } from "./openai.mjs";
import { openMcpTurn } from "./mcp-bridge.mjs";
import { acpSeedPrompt } from "./acp-core.mjs";
import { PROVIDER_OPENCODE, SECURITY_ISOLATED, SECURITY_TRUSTED } from "./ids.mjs";
export { PROVIDER_OPENCODE };
import { applyIsolatedToolPolicy, buildIsolatedProcessEnv, redactForModel } from "./isolation.mjs";
import { maskText, redactArgs, redactResult } from "../redact.mjs";
import { tr } from "../i18n.mjs";

const execFileAsync = promisify(nodeExecFile);

export const OPENCODE_ZEN_URL = "https://opencode.ai/zen/v1";
export const OPENCODE_MODELS_URL = "https://opencode.ai/zen/v1/models";
export const OPENCODE_CLI_MARKER = "opencode-cli";
// opencode.ai/docs/go: a client of the OpenCode gateway names itself and sends one stable session id per
// conversation. Both are harmless on zen and required for a Go key (see index.mjs OPENAI_PRESETS).
export const OPENCODE_CLIENT_HEADERS = { "user-agent": "griffin/1.0" };
export const OPENCODE_SESSION_HEADER = "x-opencode-session";
export const DEFAULT_OPENCODE_MODEL = "big-pickle";

export const OPENCODE_FREE_MODELS = [
  { id: "big-pickle", name: "Big Pickle (Free)" },
  { id: "glm-5.3-flash-free", name: "GLM 5.3 Flash (Free)" },
  { id: "deepseek-v4.1-flash-free", name: "DeepSeek V4.1 Flash (Free)" },
  { id: "mimo-v2.6-flash-free", name: "MiMo V2.6 Flash (Free)" },
  { id: "nemotron-3.5-super-vl-free", name: "Nemotron 3.5 Super VL (Free)" },
  { id: "nemotron-3.5-lightning-free", name: "Nemotron 3.5 Lightning (Free)" },
  { id: "beam-free", name: "Beam (Free)" },
  { id: "flint-40b-free", name: "Flint 40B (Free)" },
  { id: "hy4-flash-free", name: "HY4 Flash (Free)" },
  { id: "iceman-free", name: "Iceman (Free)" },
  { id: "seaglass-alpha-free", name: "Seaglass Alpha (Free)" },
];

function toModelRef(model, prefix = "opencode", fallback = DEFAULT_OPENCODE_MODEL) {
  const raw = String(model || "").trim();
  if (!raw || raw === "auto") return `${prefix}/${fallback}`;
  if (raw.includes("/")) return raw;
  return `${prefix}/${raw}`;
}

export function resolveOpenCodeBinary({ customBin = "", dataDir = "", env = process.env } = {}) {
  const candidates = [
    customBin,
    env?.GRIFFIN_OPENCODE_BIN,
    dataDir ? path.join(dataDir, "opencode", "node_modules", ".bin", "opencode") : "",
    "/usr/local/bin/opencode",
    "/usr/bin/opencode",
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {}
  }
  return "opencode";
}

// The chat's system rules. Griffin hands every provider options.rules (systemPrompt is an older name); this
// provider read only systemPrompt, so OpenCode turns ran without any rules at all.
export function opencodeRules(options = {}) {
  for (const v of [options.rules, options.systemPrompt]) if (typeof v === "string" && v.trim()) return v.trim();
  return "";
}

/** Write the rules where OpenCode reads system instructions (config `instructions`); the file paths to list. */
export function writeOpenCodeInstructions(configDir, options = {}) {
  const rules = opencodeRules(options);
  if (!rules) return [];
  const file = path.join(configDir, "griffin-rules.md");
  fs.writeFileSync(file, rules, { encoding: "utf8", mode: 0o600 });
  return [file];
}

// OpenCode's own words for a spent allowance (free models, Go, Zen balance).
export const OPENCODE_SPENT = /free usage limit|usage limit reached|subscribe to opencode go|insufficient (?:balance|credits)/i;

export function createOpenCodeProvider({
  id = PROVIDER_OPENCODE,
  apiKey = "",
  baseUrl = "",
  defaultModel = DEFAULT_OPENCODE_MODEL,
  reasoningEffort = "",
  dataDir = "",
  binary = "",
  // Another opencode program for the same CLI path (opencode-google.mjs): { resolveBinary, args, modelPrefix, models,
  // health, env, classifyError }. Without it the card runs opencode 1.x on OpenCode's free models, as before.
  flavor = null,
  // A flavor (the «Google AI Ultra» card) runs trusted by default: its turns get Griffin's whole toolset over MCP.
  // opencode's own tools stay off either way. The free/Zen card starts isolated; the owner's «معتمد» on its card
  // reaches each turn as options.runSecurityProfile (the runner's effectiveProfile), which makeAgent honours.
  securityProfile = SECURITY_ISOLATED,
  fetchImpl = globalThis.fetch.bind(globalThis),
  spawnImpl = nodeSpawn,
  execFileImpl = execFileAsync,
  log = console,
} = {}) {
  const profile = flavor && securityProfile === SECURITY_TRUSTED ? SECURITY_TRUSTED : SECURITY_ISOLATED;
  const realKey = !flavor && apiKey && apiKey !== OPENCODE_CLI_MARKER ? String(apiKey).trim() : "";
  const fallbackModel = flavor?.defaultModel || DEFAULT_OPENCODE_MODEL;
  const binOf = () => (flavor?.resolveBinary ? flavor.resolveBinary() : resolveOpenCodeBinary({ customBin: binary, dataDir }));
  const zenRoot = String(baseUrl || OPENCODE_ZEN_URL).replace(/\/+$/, "");

  const httpDelegate = realKey
    ? createOpenAIProvider({
        apiKey: realKey,
        baseUrl: zenRoot,
        defaultModel: defaultModel || DEFAULT_OPENCODE_MODEL,
        reasoningEffort,
        securityProfile: SECURITY_ISOLATED,
        // The OpenCode gateway asks every client to identify itself and to send a stable session id per
        // conversation; a Go key pasted in this card otherwise answers «MissingSessionID» (2026-12-15).
        headers: OPENCODE_CLIENT_HEADERS,
        sessionHeader: OPENCODE_SESSION_HEADER,
        fetchImpl,
        log,
      })
    : null;

  async function listModels() {
    if (flavor?.models) return flavor.models;
    if (httpDelegate) {
      const listed = await httpDelegate.listModels().catch(() => []);
      if (listed?.length) return listed;
    }
    try {
      const res = await fetchImpl(OPENCODE_MODELS_URL, {
        headers: realKey
          ? { authorization: `Bearer ${realKey}`, ...OPENCODE_CLIENT_HEADERS, [OPENCODE_SESSION_HEADER]: `griffin-probe-${randomUUID().slice(0, 8)}` }
          : {},
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        const body = await res.json();
        const rows = Array.isArray(body?.data) ? body.data : [];
        const free = rows.filter((m) => realKey || m?.cost?.text?.input?.price === 0);
        if (free.length) {
          return free.map((m) => ({
            id: m.id,
            name: m.cost?.text?.input?.price === 0 ? `${m.id} (Free)` : m.id,
            // Zen's own window for the model (limit.context): the gauge reads it before the family table.
            ...(Number(m.limit?.context) > 0 ? { contextWindow: Math.floor(Number(m.limit.context)) } : {}),
          }));
        }
      }
    } catch {}
    return OPENCODE_FREE_MODELS;
  }

  async function health() {
    if (httpDelegate) return httpDelegate.health();
    if (flavor?.health) return flavor.health();
    const bin = binOf();
    try {
      await execFileImpl(bin, ["--version"], {
        env: buildIsolatedProcessEnv(),
        timeout: 8_000,
      });
    } catch (error) {
      return {
        ok: false,
        error: error?.code === "ENOENT"
          ? tr("باینری opencode نصب نیست؛ یا کلید OpenCode Zen را وارد کنید (HTTP مستقیم) یا opencode-ai را در مسیر دیتا نصب کنید.")
          : `opencode binary not ready (${error?.message || error})`,
      };
    }
    try {
      const res = await fetchImpl(OPENCODE_MODELS_URL, { signal: AbortSignal.timeout(8_000) });
      if (!res.ok) return { ok: false, status: res.status, error: `http_${res.status}` };
      return { ok: true, status: res.status, mode: "cli" };
    } catch (error) {
      return { ok: false, error: error?.message || "network_error" };
    }
  }

  function makeAgent(initialSessionId, options = {}) {
    let sessionId = initialSessionId ? String(initialSessionId) : null;
    const fallbackId = sessionId || randomUUID();
    // A fresh session (after /compact, a rewind or an account move) gets the chat so far with its first
    // turn, as the other engines do; before, OpenCode started it blank.
    let seed = sessionId ? null : options.seedMessages;
    const isolatedTools = (options.runSecurityProfile ?? profile) === SECURITY_TRUSTED ? options.customTools || {} : applyIsolatedToolPolicy(options.customTools || {}, { mask: maskText });

    const mcpTool = (name, args) => ({
      type: "mcp",
      args: {
        providerIdentifier: "custom-user-tools",
        toolName: String(name || "tool").replace(/^griffin_/, ""),
        args: args && typeof args === "object" ? args : {},
      },
    });

    return {
      get agentId() {
        return sessionId || fallbackId;
      },
      async send(message, sendOptions = {}) {
        const abort = new AbortController();
        let activeChild = null;
        let mcp = null;
        let settle;
        let settled = false;
        const done = new Promise((resolve) => {
          settle = resolve;
        });
        const finish = (result) => {
          if (settled) return;
          settled = true;
          settle(result);
        };
        const emit = async (update) => {
          await sendOptions.onDelta?.({ update });
        };

        const run = {
          id: randomUUID(),
          supports: (cap) => cap === "cancel",
          async cancel() {
            abort.abort();
            mcp?.close().catch(() => {});
            try { activeChild?.kill("SIGTERM"); } catch {}
          },
          wait: () => done,
        };

        const variant = flavor?.variant?.(sendOptions.effort || options.effort || reasoningEffort) || "";
        const baseRef = toModelRef(sendOptions.model?.id || options.model?.id || options.model || defaultModel, flavor?.modelPrefix, fallbackModel);
        const modelRef = variant ? `${baseRef.replace(/#.*$/, "")}#${variant}` : baseRef;
        const asked = typeof message === "string" ? message : String(message?.text || "");
        // The owner's pictures: attached with -f (opencode reads them as the message's images). They were
        // dropped before (2026-12-29), so a picture sent to a Gemini/OpenCode chat «never arrived».
        const images = typeof message === "string" ? [] : (message?.images || []).filter((image) => image?.data);
        // PDFs too (forEngine keeps them for this engine; they were dropped the same way).
        const pdfs = typeof message === "string" ? [] : (message?.files || []).filter((file) => file?.data && /pdf/i.test(String(file.mimeType || "")));
        const promptText = seed?.length ? acpSeedPrompt(seed, asked) : asked;
        seed = null;

        (async () => {
          // Everything below runs inside this try: a failure while preparing the sandbox (disk full,
          // ENOTDIR, …) used to reject anonymously and leave wait() pending forever.
          let homeBase = null;
          let configHome = null;
          try {
          const bin = binOf();
          homeBase = dataDir
            ? path.join(dataDir, "opencode-homes", id)
            : fs.mkdtempSync(path.join(os.tmpdir(), "griffin-opencode-"));
          const dataHome = path.join(homeBase, ".local", "share");
          const cacheHome = path.join(homeBase, ".cache");
          const stateHome = path.join(homeBase, ".local", "state");
          const sandboxCwd = path.join(homeBase, "workspace");
          fs.mkdirSync(homeBase, { recursive: true, mode: 0o700 });
          configHome = fs.mkdtempSync(path.join(homeBase, "turn-config-"));
          const configDir = path.join(configHome, "opencode");
          fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
          fs.mkdirSync(dataHome, { recursive: true, mode: 0o700 });
          fs.mkdirSync(cacheHome, { recursive: true, mode: 0o700 });
          fs.mkdirSync(stateHome, { recursive: true, mode: 0o700 });
          fs.mkdirSync(sandboxCwd, { recursive: true, mode: 0o700 });

          try {
            mcp = await openMcpTurn({ root: path.join(homeBase, ".config", "opencode"), chatId: options.chatId, sessionId, tools: isolatedTools, redact: (options.runSecurityProfile ?? profile) !== SECURITY_TRUSTED });
            if (abort.signal.aborted) return finish({ status: "cancelled" });
            const hasTools = Boolean(mcp.command);

            const permissionMap = {
              "*": "deny",
              bash: "deny",
              read: "deny",
              edit: "deny",
              write: "deny",
              apply_patch: "deny",
              glob: "deny",
              grep: "deny",
              list: "deny",
              patch: "deny",
              webfetch: "deny",
              websearch: "deny",
              codesearch: "deny",
              skill: "deny",
              lsp: "deny",
              task: "deny",
              todowrite: "deny",
              todoread: "deny",
              question: "deny",
              doom_loop: "deny",
              external_directory: "deny",
              ...(hasTools ? { "griffin*": "allow" } : {}),
            };

            const instructions = writeOpenCodeInstructions(configDir, options);
            const config = {
              tools: {
                bash: false,
                read: false,
                write: false,
                edit: false,
                apply_patch: false,
                glob: false,
                grep: false,
                list: false,
                patch: false,
                webfetch: false,
                websearch: false,
                codesearch: false,
                skill: false,
                lsp: false,
                task: false,
                todowrite: false,
                todoread: false,
                question: false,
              },
              permission: permissionMap,
              // The rules go in OpenCode's own system channel (instructions files), not as user text.
              ...(instructions.length ? { instructions } : {}),
              ...(hasTools ? { mcp: { griffin: { type: "local", command: mcp.command, enabled: true } } } : {}),
            };
            fs.writeFileSync(path.join(configDir, "opencode.json"), JSON.stringify(config, null, 2), { encoding: "utf8", mode: 0o600 });

            // --print-logs at ERROR: opencode 1.x writes a refused request («Free usage limit reached») only to its
            // log and then neither exits nor prints a json error, so the turn hung on «running» for good
            // (2026-12-29, two requests at once on a free account). On stderr the turn can end it (below).
            const args = ["run", ...(flavor?.args || []), ...(flavor ? [] : ["--print-logs", "--log-level", "ERROR"]), "--format", "json", "-m", modelRef];
            if (sessionId) args.push("--session", sessionId);
            args.push(String(promptText || ""));
            // After the message: -f takes every word after it (yargs array), so nothing may follow the files.
            // They live in this turn's own config folder, removed when the turn ends.
            images.forEach((image, i) => {
              const ext = String(image.mimeType || "image/png").split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "png";
              const file = path.join(configHome, `picture-${i + 1}.${ext}`);
              fs.writeFileSync(file, Buffer.from(String(image.data), "base64"), { mode: 0o600 });
              args.push("-f", file);
            });
            pdfs.forEach((pdf, i) => {
              const name = String(pdf.name || `file-${i + 1}.pdf`).replace(/[^\w.\-]/g, "_").replace(/^\.+/, "") || `file-${i + 1}.pdf`;
              const file = path.join(configHome, `${i + 1}-${name.endsWith(".pdf") ? name : `${name}.pdf`}`);
              fs.writeFileSync(file, Buffer.from(String(pdf.data), "base64"), { mode: 0o600 });
              args.push("-f", file);
            });

            const isolatedEnv = buildIsolatedProcessEnv({
              extra: {
                HOME: homeBase,
                XDG_CONFIG_HOME: configHome,
                XDG_DATA_HOME: dataHome,
                XDG_CACHE_HOME: cacheHome,
                XDG_STATE_HOME: stateHome,
                OPENCODE_DISABLE_AUTOUPDATE: "1",
                OPENCODE_DISABLE_PROJECT_CONFIG: "1",
                OPENCODE_DISABLE_EXTERNAL_SKILLS: "1",
                OPENCODE_DISABLE_CLAUDE_CODE: "1",
                OPENCODE_DISABLE_CLAUDE_CODE_PROMPT: "1",
                OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: "1",
                OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
                OPENCODE_DISABLE_LSP_DOWNLOAD: "1",
                OPENCODE_PERMISSION: JSON.stringify(permissionMap),
              },
            });
            // The account's own fixed exit and clock (account-egress.mjs), for a flavor that signs in to a vendor.
            if (flavor?.env) Object.assign(isolatedEnv, flavor.env(isolatedEnv));

            const child = spawnImpl(bin, args, {
              cwd: sandboxCwd,
              env: isolatedEnv,
              stdio: ["ignore", "pipe", "pipe"],
              signal: abort.signal,
            });
            activeChild = child;

            let stderrText = "";
            let emittedText = false;
            let lastError = null;
            const seenTextParts = new Set();
            const textByMsg = new Map();
            let lastBlockText = "";
            const totalUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
            const closePromise = new Promise((resolve) => {
              if (child.exitCode !== null) return resolve(child.exitCode);
              child.once("close", (code) => resolve(code ?? 0));
              child.once("error", (err) => {
                if (err?.code === "ENOENT" && flavor) {
                  lastError = lastError || new Error(tr("باینری opencode-2 در این نصب نیست؛ نصب باید به نسخهٔ تازهٔ گریفین به‌روز شود."));
                } else if (err?.code === "ENOENT") {
                  lastError = lastError || new Error(tr("باینری opencode در کانتینر نصب نیست؛ کلید OpenCode Zen را در تنظیمات موتور وارد کنید (HTTP مستقیم بدون باینری) یا opencode-ai را روی کپسول نصب کنید."));
                } else {
                  lastError = lastError || err;
                }
                try { child.stdout?.end?.(); } catch {}
                resolve(1);
              });
            });

            child.stderr?.on("data", (chunk) => {
              stderrText += String(chunk || "");
              if (stderrText.length > 8_000) stderrText = stderrText.slice(-8_000);
              // A spent free allowance never recovers inside this run: end it now as a plan limit, so the
              // chat moves to another engine instead of waiting on a process that will not finish.
              const spent = !lastError && String(chunk || "").split("\n").find((line) => OPENCODE_SPENT.test(line));
              if (spent) {
                lastError = Object.assign(new Error((/Free usage limit[^"]*/i.exec(spent) || [spent])[0].trim().slice(0, 300)), { code: "plan_limit", autoFallback: true });
                try { child.kill("SIGTERM"); } catch {}
              }
            });

            const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
            for await (const rawLine of rl) {
              const line = rawLine.trim();
              if (!line || !line.startsWith("{")) continue;
              let ev;
              try {
                ev = JSON.parse(line);
              } catch {
                continue;
              }
              if (ev.sessionID && !sessionId) {
                sessionId = ev.sessionID;
                mcp.remember(sessionId);
                sendOptions.onSessionId?.(sessionId);
              }
              if (ev.type === "text" && ev.part?.text) {
                const raw = String(ev.part.text);
                const partId = ev.part.id ? String(ev.part.id) : "";
                const msgId = ev.part.messageID ? String(ev.part.messageID) : "";
                // opencode 2 emits whole-part text on session.text.ended and again in reconcile() with a
                // synthetic part id; never emit the same part or an identical whole-message block twice.
                if (partId && seenTextParts.has(partId)) continue;
                if (partId) seenTextParts.add(partId);
                if (msgId) {
                  const prev = textByMsg.get(msgId) || "";
                  if (prev === raw || (raw.length >= 32 && prev.endsWith(raw))) continue;
                  textByMsg.set(msgId, prev + raw);
                } else if (raw.length >= 80 && raw === lastBlockText) {
                  continue;
                }
                lastBlockText = raw;
                emittedText = true;
                await emit({ type: "text-delta", text: raw });
              } else if (ev.type === "tool_use" && ev.part) {
                lastBlockText = "";
                textByMsg.clear();
                const callId = ev.part.callID || ev.part.id || randomUUID();
                const toolName = String(ev.part.tool || "tool");
                const state = ev.part.state || {};
                const input = redactArgs(toolName, state.input || {});
                await emit({
                  type: "tool-call-started",
                  callId,
                  toolCall: mcpTool(toolName, input),
                });
                if (state.status === "completed" || state.status === "error") {
                  const isErr = state.status === "error";
                  const outText = maskText(String(state.output ?? state.error ?? ""));
                  await emit({
                    type: "tool-call-completed",
                    callId,
                    toolCall: {
                      ...mcpTool(toolName, input),
                      result: {
                        status: isErr ? "error" : "success",
                        value: { content: [{ type: "text", text: outText }] },
                      },
                    },
                  });
                }
              } else if (ev.type === "step_finish" && ev.part?.tokens) {
                const t = ev.part.tokens;
                totalUsage.input += Number(t.input || 0);
                totalUsage.output += Number(t.output || 0);
                totalUsage.cacheRead += Number(t.cache?.read || 0);
                totalUsage.cacheWrite += Number(t.cache?.write || 0);
              } else if (ev.type === "error") {
                const msg = ev.error?.data?.message || ev.error?.message || ev.error?.name || "OpenCode error";
                const status = Number(ev.error?.data?.statusCode || ev.error?.status || 0);
                // opencode 2 names the error ({ type: "provider.free-limit", message }); 1.x has data.statusCode.
                const meaning = flavor?.classifyError?.(String(msg), { type: String(ev.error?.type || ev.error?.name || "") }) || {};
                lastError = Object.assign(new Error(String(meaning.message || msg)), { status, ...meaning });
              }
            }

            const exitCode = await closePromise;

            if (totalUsage.input || totalUsage.output) {
              await emit({ type: "turn-ended", usage: { ...totalUsage, summed: true } });
            }
            if (lastError) throw lastError;
            if (exitCode !== 0 && !emittedText && !abort.signal.aborted) {
              throw new Error(stderrText.trim() || `opencode exited with code ${exitCode}`);
            }
            finish({ status: abort.signal.aborted ? "cancelled" : "finished" });
          } catch (error) {
            finish({
              status: abort.signal.aborted ? "cancelled" : "error",
              error: {
                message: String(error?.message || error),
                ...(error?.code === "plan_limit" || error?.code === "auth"
                  ? { code: error.code, ...(error.autoFallback !== undefined ? { autoFallback: error.autoFallback } : {}), ...(error.resetsAt ? { resetsAt: error.resetsAt } : {}) }
                  // A spent free allowance («Free usage limit reached … subscribe to OpenCode Go … or switch models»)
                  // is a spent plan: the chat moves to another engine. It came as a 429 or with no status, and stayed put.
                  : OPENCODE_SPENT.test(String(error?.message || "")) ? { code: "plan_limit", autoFallback: true }
                  : error?.status === 429 ? { code: "plan_limit", autoFallback: false } : {}),
              },
            });
          } finally {
            // Kill before dropping the handle: a child that outlived an error kept running (and kept
            // its stdout pipe open) with nobody holding it.
            if (activeChild) {
              try { activeChild.kill("SIGTERM"); } catch {}
              try { activeChild.kill("SIGKILL"); } catch {}
            }
            activeChild = null;
            await mcp?.close().catch(() => {});
            try { fs.rmSync(configHome, { recursive: true, force: true }); } catch {}
            if (!dataDir && homeBase) {
              try { fs.rmSync(homeBase, { recursive: true, force: true }); } catch {}
            }
          }
          } catch (error) {
            finish({
              status: abort.signal.aborted ? "cancelled" : "error",
              error: { message: String(error?.message || error) },
            });
            try { fs.rmSync(configHome, { recursive: true, force: true }); } catch {}
            if (!dataDir && homeBase) {
              try { fs.rmSync(homeBase, { recursive: true, force: true }); } catch {}
            }
          }
        })();

        return run;
      },
    };
  }

  return {
    kind: PROVIDER_OPENCODE,
    securityProfile: profile,
    refreshToolsPerTurn: !httpDelegate,
    mode: flavor?.mode || (realKey ? "zen" : "cli"),
    ...(flavor?.plan ? { plan: flavor.plan } : {}),
    defaultModel: defaultModel || fallbackModel,
    listModels,
    health,
    create: (options = {}) => (httpDelegate ? httpDelegate.create(options) : makeAgent(options.agentId || null, options)),
    resume: (agentId, options = {}) => (httpDelegate ? httpDelegate.resume(agentId, options) : makeAgent(agentId, options)),
    resetSession: () => {},
  };
}
