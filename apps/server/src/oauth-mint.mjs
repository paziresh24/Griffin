// OAuth sign-in flows that mint an API key or SDK OAuth grant for an engine account:
//   - zcode-zai / zcode-bigmodel (omc-zcode-oauth): ZCode CLI OAuth -> personal/team API key (id.secretKey)
//     + Z.ai coding-plan JWTs so quota & reset cards light up automatically.
//   - stepcode / stepcode-oversea (omc-stepcode-oauth): StepFun CLI login -> step_plan API key.
//   - openrouter: OpenRouter PKCE OAuth (loopback + manual paste) -> sk-or-v1-... API key.
//   - qoder / qoder-cn (omc-qoder-oauth): Qoder PKCE device login -> deviceToken + jobToken JSON grant
//     consumed by @qoder-ai/qoder-agent-sdk jobToken() with single-flight token refresh.
//
// Every outgoing HTTP request uses createEgressFetch(egressOf(accountId)) so an account with a pinned
// proxyUrl never touches the vendor's auth servers from the host's bare IP. No secret or token is
// ever logged or returned in HTTP responses.

import crypto from "node:crypto";
import http from "node:http";
import { createEgressFetch } from "./account-egress.mjs";
import { tr } from "./i18n.mjs";

const ZCODE_ORIGIN = "https://zcode.z.ai";

export const QODER_SITES = {
  qoder: {
    id: "qoder",
    label: "Qoder (.com)",
    web: "https://qoder.com",
    openApi: "https://openapi.qoder.sh",
    clientId: "732aef47-9cf2-46a2-95fe-4cebb5d0d1fa",
  },
  "qoder-cn": {
    id: "qoder-cn",
    label: "Qoder CN (.cn)",
    web: "https://qoder.cn",
    openApi: "https://openapi.qoder.com.cn",
    clientId: "e883ade2-e6e3-4d6d-adf7-f92ceff5fdcb",
  },
};

export const STEPCODE_SITES = {
  stepcode: {
    id: "stepcode",
    label: "StepCode (StepFun CN)",
    profile: "step_plan",
    authBase: "https://platform.stepfun.com",
    openaiBase: "https://api.stepfun.com/step_plan/v1",
    anthropicBase: "https://api.stepfun.com/step_plan",
  },
  "stepcode-oversea": {
    id: "stepcode-oversea",
    label: "StepCode Global (StepFun AI)",
    profile: "step_plan_oversea",
    authBase: "https://platform.stepfun.ai",
    openaiBase: "https://api.stepfun.ai/step_plan/v1",
    anthropicBase: "https://api.stepfun.ai/step_plan",
  },
};

export const OAUTH_MINT_METHODS = {
  "zcode-zai": { id: "zcode-zai", label: "ZCode (Z.ai)", target: "key", vendor: "zai" },
  "zcode-bigmodel": { id: "zcode-bigmodel", label: "ZCode (BigModel CN)", target: "key", vendor: "bigmodel" },
  stepcode: { id: "stepcode", label: "StepCode (StepFun CN)", target: "key", vendor: "stepcode" },
  "stepcode-oversea": { id: "stepcode-oversea", label: "StepCode Global (StepFun AI)", target: "key", vendor: "stepcode-oversea" },
  openrouter: { id: "openrouter", label: "OpenRouter (OAuth PKCE)", target: "key", vendor: "openrouter" },
  qoder: { id: "qoder", label: "Qoder (.com)", target: "qoder", vendor: "qoder" },
  "qoder-cn": { id: "qoder-cn", label: "Qoder CN (.cn)", target: "qoder", vendor: "qoder-cn" },
};

export const oauthMintMethodOf = (id) => OAUTH_MINT_METHODS[id] || null;

const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : "");
const isRecord = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pkce = () => {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
};

function parseExpiryMs(obj, nowMs = Date.now()) {
  if (!isRecord(obj)) return 0;
  for (const key of ["expire_time", "expires_at", "expiresAt", "expireAt"]) {
    const raw = obj[key];
    if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
      return raw > 1e12 ? raw : raw * 1_000;
    }
    if (typeof raw === "string" && raw.trim()) {
      const asNum = Number(raw);
      if (Number.isFinite(asNum) && asNum > 0) return asNum > 1e12 ? asNum : asNum * 1_000;
      const parsed = Date.parse(raw);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  const ttl = Number(obj.expires_in ?? obj.expiresIn ?? 0);
  if (Number.isFinite(ttl) && ttl > 0) return nowMs + ttl * 1_000;
  return 0;
}

/** Parse a stored Qoder OAuth grant JSON from secrets ("engine/<id>"), or null for a plain string PAT. */
export function parseQoderOAuthGrant(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const obj = JSON.parse(trimmed);
    if (!isRecord(obj) || obj.oauth !== "qoder" || !str(obj.access)) return null;
    return {
      oauth: "qoder",
      site: obj.site === "qoder-cn" ? "qoder-cn" : "qoder",
      access: str(obj.access),
      refresh: str(obj.refresh),
      expires: Number(obj.expires) || 0,
      deviceToken: str(obj.deviceToken),
      deviceRefresh: str(obj.deviceRefresh),
      deviceChat: Boolean(obj.deviceChat),
      machineId: str(obj.machineId),
      uid: str(obj.uid) || null,
      email: str(obj.email) || null,
      name: str(obj.name) || null,
    };
  } catch {
    return null;
  }
}

async function fetchJson(fetchFn, url, { method = "GET", headers = {}, body, timeoutMs = 20_000, signal } = {}) {
  const sig = signal || AbortSignal.timeout(timeoutMs);
  const res = await fetchFn(url, {
    method,
    headers: {
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
    signal: sig,
  });
  const text = await res.text();
  if (text.length > 524_288) throw new Error("response too large");
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, ok: res.ok, json, text };
}

/**
 * Refresh a Qoder OAuth grant (single-use refresh_token; callers must deduplicate concurrent refreshes).
 * Falls back from jobToken/refresh to deviceToken/refresh + /api/v1/me/jobToken when needed.
 */
export async function refreshQoderGrant(grant, { egress = null, fetchImpl = fetch, now = () => Date.now(), signal } = {}) {
  const site = QODER_SITES[grant?.site] || QODER_SITES.qoder;
  const f = egress?.proxyUrl ? createEgressFetch(egress, { baseFetch: fetchImpl }) : fetchImpl;
  const uaHeaders = { "User-Agent": "Qoder" };

  if (!grant.deviceChat && str(grant.refresh)) {
    const res = await fetchJson(f, `${site.openApi}/api/v1/jobToken/refresh`, {
      method: "POST",
      headers: uaHeaders,
      body: { refresh_token: grant.refresh },
      signal,
    });
    if (res.ok && isRecord(res.json)) {
      const d = isRecord(res.json.data) ? res.json.data : res.json;
      const access = str(d.token || d.access_token);
      if (access) {
        return {
          ...grant,
          access,
          refresh: str(d.refresh_token || d.refreshToken) || grant.refresh,
          expires: parseExpiryMs(d, now()) || now() + 55 * 60_000,
        };
      }
    }
    if (res.status !== 400 && res.status !== 401 && res.status !== 403 && !str(grant.deviceRefresh)) {
      throw Object.assign(new Error(tr("تمدید نشست Qoder ناموفق بود (HTTP {status})", { status: res.status })), { status: res.status });
    }
  }

  const devRef = str(grant.deviceRefresh || (grant.deviceChat ? grant.refresh : ""));
  if (!devRef) {
    throw Object.assign(new Error(tr("نشست Qoder منقضی شده؛ دوباره وارد شوید")), { code: "auth_final", status: 401 });
  }
  const devRes = await fetchJson(f, `${site.openApi}/api/v1/deviceToken/refresh`, {
    method: "POST",
    headers: uaHeaders,
    body: { refresh_token: devRef },
    signal,
  });
  if (!devRes.ok || !isRecord(devRes.json)) {
    throw Object.assign(new Error(tr("تمدید توکن دستگاه Qoder رد شد (HTTP {status})", { status: devRes.status })), {
      status: devRes.status,
      ...(devRes.status === 401 || devRes.status === 403 ? { code: "auth_final" } : {}),
    });
  }
  const dd = isRecord(devRes.json.data) ? devRes.json.data : devRes.json;
  const deviceToken = str(dd.token || dd.access_token);
  const deviceRefresh = str(dd.refresh_token || dd.refreshToken) || devRef;
  const deviceExpires = parseExpiryMs(dd, now()) || now() + 55 * 60_000;
  if (!deviceToken) throw new Error(tr("پاسخ تمدید Qoder فاقد توکن بود"));

  if (!grant.deviceChat) {
    const jobRes = await fetchJson(f, `${site.openApi}/api/v1/me/jobToken`, {
      method: "POST",
      headers: { ...uaHeaders, Authorization: `Bearer ${deviceToken}` },
      body: { clientId: site.clientId },
      signal,
    });
    if (jobRes.ok && isRecord(jobRes.json)) {
      const jd = isRecord(jobRes.json.data) ? jobRes.json.data : jobRes.json;
      const access = str(jd.token || jd.access_token);
      if (access) {
        return {
          ...grant,
          access,
          refresh: str(jd.refresh_token || jd.refreshToken) || grant.refresh,
          expires: parseExpiryMs(jd, now()) || now() + 55 * 60_000,
          deviceToken,
          deviceRefresh,
        };
      }
    }
    if (site.id !== "qoder-cn") {
      throw Object.assign(new Error(tr("دریافت jobToken از Qoder ناموفق بود (HTTP {status})", { status: jobRes.status })), { status: jobRes.status });
    }
  }

  return {
    ...grant,
    access: deviceToken,
    refresh: deviceRefresh,
    expires: deviceExpires,
    deviceToken,
    deviceRefresh,
    deviceChat: true,
  };
}

// ---- ZCode (Z.ai & BigModel) API key minting helpers ----

const bizCodeOk = (code) => code == null || code === 0 || code === 200 || code === "0" || code === "200";

function unwrapBiz(json, label) {
  if (!isRecord(json)) throw new Error(tr("{label}: پاسخ نامعتبر", { label }));
  if (!bizCodeOk(json.code) || json.success === false) {
    const msg = str(json.msg || json.message || json.error) || `code ${json.code}`;
    throw new Error(`${label}: ${msg.slice(0, 180)}`);
  }
  return json.data !== undefined ? json.data : json;
}

function extractKeyList(data) {
  if (Array.isArray(data)) return data;
  if (!isRecord(data)) return [];
  for (const field of ["list", "records", "items", "rows", "apiKeys", "data"]) {
    if (Array.isArray(data[field])) return data[field];
  }
  return [];
}

function assembleZcodeKey(keyId, copyData) {
  if (typeof copyData === "string" && copyData.trim()) {
    const s = copyData.trim();
    return s.includes(".") || !keyId ? s : `${keyId}.${s}`;
  }
  if (isRecord(copyData)) {
    const full = str(copyData.fullKey || copyData.fullApiKey || copyData.key);
    if (full.includes(".")) return full;
    const sec = str(copyData.secretKey || copyData.secret);
    const idPart = str(copyData.apiKey || copyData.id || keyId);
    if (sec.includes(".")) return sec;
    if (idPart && sec) return `${idPart}.${sec}`;
    if (idPart.includes(".")) return idPart;
  }
  if (keyId && keyId.includes(".")) return keyId;
  return "";
}

async function mintProjectApiKey(f, { root, bizAuth, orgId, projId, keyName, isTeam }) {
  const headers = {
    Authorization: bizAuth,
    ...(isTeam
      ? {
          "Bigmodel-Organization": orgId,
          "Bigmodel-Project": projId,
          "Set-Language": "en",
          "Accept-Language": "en-US,en",
        }
      : {}),
  };
  const basePath = `${root}/api/biz/v1/organization/${encodeURIComponent(orgId)}/projects/${encodeURIComponent(projId)}/api_keys`;
  const listRes = await fetchJson(f, `${basePath}?pageSize=50&pageNum=1`, { headers });
  if (!listRes.ok) throw new Error(tr("خواندن کلیدهای پروژه ناموفق بود (HTTP {status})", { status: listRes.status }));
  const listData = unwrapBiz(listRes.json, "api_keys");
  const items = extractKeyList(listData);
  let item = items.find((k) => isRecord(k) && str(k.name || k.apiKeyName) === keyName);
  if (!item) {
    const createRes = await fetchJson(f, basePath, {
      method: "POST",
      headers,
      body: isTeam ? { name: keyName, keyType: 2 } : { name: keyName },
    });
    if (!createRes.ok) throw new Error(tr("ساخت کلید در حساب ناموفق بود (HTTP {status})", { status: createRes.status }));
    const created = unwrapBiz(createRes.json, "create_api_key");
    item = isRecord(created) ? created : { apiKey: str(created) };
  }
  const directFull = assembleZcodeKey(str(item?.apiKey || item?.id || item?.keyId), item);
  if (directFull && directFull.includes(".")) return directFull;
  const keyId = str(item?.apiKey || item?.id || item?.keyId);
  if (!keyId) throw new Error(tr("شناسهٔ کلید از حساب ZCode دریافت نشد"));
  const copyRes = await fetchJson(f, `${basePath}/copy/${encodeURIComponent(keyId)}`, { headers });
  if (!copyRes.ok) throw new Error(tr("دریافت کلید کامل ناموفق بود (HTTP {status})", { status: copyRes.status }));
  const copyData = unwrapBiz(copyRes.json, "copy_api_key");
  const fullKey = assembleZcodeKey(keyId, copyData);
  if (!fullKey) throw new Error(tr("کلید معتبر از حساب ZCode ساخته نشد"));
  return fullKey;
}

async function hasActiveTeamSub(f, { root, bizAuth, orgId, projId }) {
  try {
    const res = await fetchJson(f, `${root}/api/biz/team/subscribe/product/querySubscribeDetail`, {
      headers: {
        Authorization: bizAuth,
        "Bigmodel-Organization": orgId,
        "Bigmodel-Project": projId,
        "Set-Language": "en",
        "Accept-Language": "en-US,en",
      },
    });
    if (!res.ok || !isRecord(res.json)) return false;
    const raw = JSON.stringify(res.json);
    return /EFFECTIVE/i.test(raw) && /VALID/i.test(raw);
  } catch {
    return false;
  }
}

export async function mintZcodeApiKey(f, { root, bizAuth }) {
  const custRes = await fetchJson(f, `${root}/api/biz/customer/getCustomerInfo`, {
    headers: { Authorization: bizAuth },
  });
  if (!custRes.ok) throw new Error(tr("خواندن اطلاعات سازمان ناموفق بود (HTTP {status})", { status: custRes.status }));
  const cust = unwrapBiz(custRes.json, "customer");
  const orgs = Array.isArray(cust?.organizations) ? cust.organizations : [];
  const personal = [];
  const teams = [];
  for (const org of orgs) {
    if (!isRecord(org)) continue;
    const orgId = str(org.organizationId || org.id);
    const orgName = str(org.organizationName || org.name);
    if (!orgId) continue;
    for (const proj of Array.isArray(org.projects) ? org.projects : []) {
      if (!isRecord(proj)) continue;
      const projId = str(proj.projectId || proj.id);
      if (!projId) continue;
      const projName = str(proj.projectName || proj.name);
      const isTeam = String(proj.projectType ?? "") === "2";
      const entry = {
        orgId,
        projId,
        preferred: projName === "默认项目" || orgName === "默认机构" || Boolean(proj.isDefault || org.isDefault),
      };
      if (isTeam) teams.push(entry);
      else personal.push(entry);
    }
  }
  personal.sort((a, b) => Number(b.preferred) - Number(a.preferred));
  let lastErr = null;
  for (const p of personal) {
    try {
      return await mintProjectApiKey(f, { root, bizAuth, orgId: p.orgId, projId: p.projId, keyName: "zcode-api-key", isTeam: false });
    } catch (err) {
      lastErr = err;
    }
  }
  const activeTeams = [];
  const otherTeams = [];
  for (const t of teams) {
    if (await hasActiveTeamSub(f, { root, bizAuth, orgId: t.orgId, projId: t.projId })) activeTeams.push(t);
    else otherTeams.push(t);
  }
  for (const t of [...activeTeams, ...otherTeams]) {
    try {
      return await mintProjectApiKey(f, { root, bizAuth, orgId: t.orgId, projId: t.projId, keyName: "zcode-team-api-key", isTeam: true });
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error(tr("هیچ پروژهٔ فعالی برای صدور کلید در این حساب پیدا نشد"));
}

function extractOpenRouterCode(input) {
  const raw = str(input);
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      return str(u.searchParams.get("code"));
    } catch {
      return "";
    }
  }
  if (raw.includes("code=")) {
    const m = /[?&]code=([^&#\s]+)/.exec(raw) || /^code=([^&#\s]+)/.exec(raw);
    if (m) return decodeURIComponent(m[1]);
  }
  return raw;
}

export function createOAuthMint({
  secrets,
  egressOf = () => null,
  onMinted = () => {},
  fetchImpl = fetch,
  now = () => Date.now(),
  listenLoopback = true,
} = {}) {
  const flows = new Map(); // accountId -> flow state
  const fetchFor = (id) => {
    const eg = egressOf?.(id);
    return eg?.proxyUrl ? createEgressFetch(eg, { baseFetch: fetchImpl }) : fetchImpl;
  };

  function cleanupFlow(flow) {
    if (!flow) return;
    flow.cancelled = true;
    if (flow.timer) clearTimeout(flow.timer);
    flow.timer = null;
    if (flow.server) {
      try {
        flow.server.close();
      } catch {}
      flow.server = null;
    }
  }

  function publicStatus(flow) {
    if (!flow) return { status: "idle" };
    if (flow.status === "pending" && flow.expiresAt && now() >= flow.expiresAt) {
      cleanupFlow(flow);
      flow.status = "failed";
      flow.error = tr("مهلت ورود تمام شد؛ دوباره «ورود» را بزنید.");
    }
    return {
      status: flow.status,
      method: flow.method,
      ...(flow.url ? { url: flow.url } : {}),
      ...(flow.expiresAt ? { expiresAt: flow.expiresAt } : {}),
      ...(flow.needsCodePaste ? { needsCodePaste: true } : {}),
      ...(flow.hint ? { hint: flow.hint } : {}),
      ...(flow.error ? { error: flow.error } : {}),
      ...(flow.email ? { email: flow.email } : {}),
      ...(flow.name ? { name: flow.name } : {}),
    };
  }

  function finishReady(accountId, flow, secretValue, meta = {}) {
    cleanupFlow(flow);
    secrets.set(`engine/${accountId}`, secretValue, { note: `engine ${accountId} (${flow.method})` });
    flow.status = "ready";
    flow.email = meta.email || null;
    flow.name = meta.name || null;
    delete flow.url;
    onMinted(accountId, { method: flow.method, ...meta });
  }

  function finishFailed(flow, message) {
    cleanupFlow(flow);
    flow.status = "failed";
    flow.error = String(message || tr("ورود ناموفق بود")).slice(0, 240);
  }

  async function startZcode(accountId, method) {
    const provider = method === "zcode-bigmodel" ? "bigmodel" : "zai";
    const f = fetchFor(accountId);
    const pollToken = crypto.randomBytes(32).toString("hex");
    const initRes = await fetchJson(f, `${ZCODE_ORIGIN}/api/v1/oauth/cli/init`, {
      method: "POST",
      headers: { Authorization: `Bearer ${pollToken}` },
      body: { provider },
    });
    if (!initRes.ok || !isRecord(initRes.json) || initRes.json.code !== 0 || !isRecord(initRes.json.data)) {
      const msg = str(initRes.json?.msg || initRes.json?.message) || `HTTP ${initRes.status}`;
      throw new Error(tr("شروع ورود ZCode ناموفق بود ({detail})", { detail: msg }));
    }
    const d = initRes.json.data;
    const flowId = str(d.flow_id);
    const url = str(d.authorize_url);
    if (!flowId || !url) throw new Error(tr("پاسخ شروع ورود ZCode ناقص بود"));
    const expiresAt = Number(d.expires_at) > 0 ? (d.expires_at > 1e12 ? d.expires_at : d.expires_at * 1_000) : now() + 10 * 60_000;
    const intervalMs = Math.max(2_000, (Number(d.poll_interval_sec) || 2) * 1_000);
    const flow = { status: "pending", method, url, expiresAt, cancelled: false, timer: null };
    flows.set(accountId, flow);

    const step = async () => {
      if (flow.cancelled || flows.get(accountId) !== flow) return;
      if (now() >= flow.expiresAt) return finishFailed(flow, tr("مهلت ورود ZCode تمام شد"));
      try {
        const pollRes = await fetchJson(fetchFor(accountId), `${ZCODE_ORIGIN}/api/v1/oauth/cli/poll/${encodeURIComponent(flowId)}`, {
          headers: { Authorization: `Bearer ${pollToken}` },
        });
        if (flow.cancelled || flows.get(accountId) !== flow) return;
        if (pollRes.ok && isRecord(pollRes.json) && pollRes.json.code === 0 && isRecord(pollRes.json.data)) {
          const pd = pollRes.json.data;
          const st = str(pd.status);
          if (st === "failed") return finishFailed(flow, str(pollRes.json.msg) || tr("ورود ZCode رد شد"));
          if (st === "ready") {
            const zcodeJwt = str(pd.token);
            const user = isRecord(pd.user) ? pd.user : {};
            const email = str(user.email);
            const name = str(user.name);
            const uid = str(user.user_id);
            let bizAuth = "";
            let bizJwt = "";
            let root = "";
            if (provider === "zai") {
              const oauthToken = str(pd.zai?.access_token || pd.zai?.accessToken);
              if (!oauthToken) return finishFailed(flow, tr("توکن Z.ai از ZCode دریافت نشد"));
              const loginRes = await fetchJson(fetchFor(accountId), "https://api.z.ai/api/auth/z/login", {
                method: "POST",
                body: { token: oauthToken },
              });
              const loginData = unwrapBiz(loginRes.json, "zai login");
              bizJwt = str(loginData?.access_token || loginData?.accessToken);
              if (!bizJwt) return finishFailed(flow, tr("توکن تجاری Z.ai دریافت نشد"));
              bizAuth = `Bearer ${bizJwt}`;
              root = "https://api.z.ai";
            } else {
              const siteToken = str(pd.bigmodel?.access_token || pd.bigmodel?.accessToken);
              if (!siteToken) return finishFailed(flow, tr("توکن BigModel از ZCode دریافت نشد"));
              bizAuth = /^bearer\s+/i.test(siteToken) ? siteToken : `Bearer ${siteToken}`;
              root = "https://bigmodel.cn";
            }
            const mintedKey = await mintZcodeApiKey(fetchFor(accountId), { root, bizAuth });
            return finishReady(accountId, flow, mintedKey, {
              email,
              name,
              uid,
              vendor: provider,
              ...(provider === "zai" && zcodeJwt && bizJwt ? { zcodeJwt, bizJwt } : {}),
            });
          }
        } else if (pollRes.status >= 400 && pollRes.status < 500 && pollRes.status !== 408 && pollRes.status !== 429) {
          return finishFailed(flow, tr("خطا در بررسی ورود ZCode (HTTP {status})", { status: pollRes.status }));
        }
      } catch (err) {
        if (flow.cancelled || flows.get(accountId) !== flow) return;
        // Minting failure after ready is terminal; transient poll network hiccups retry until expiry.
        if (err && /پروژه|کلید|سازمان|zai login/.test(String(err.message || ""))) {
          return finishFailed(flow, err.message);
        }
      }
      if (!flow.cancelled && flows.get(accountId) === flow) {
        flow.timer = setTimeout(step, intervalMs);
        flow.timer.unref?.();
      }
    };
    flow.timer = setTimeout(step, intervalMs);
    flow.timer.unref?.();
    return publicStatus(flow);
  }

  async function startStepcode(accountId, method) {
    const site = STEPCODE_SITES[method] || STEPCODE_SITES.stepcode;
    const f = fetchFor(accountId);
    const pollToken = crypto.randomBytes(32).toString("hex");
    const platform = `${process.platform}-${process.arch === "arm64" ? "arm64" : "amd64"}`;
    const initRes = await fetchJson(f, `${site.authBase}/api/stdhttp/v1/cli-login/init`, {
      method: "POST",
      headers: { Authorization: `Bearer ${pollToken}` },
      body: {
        profile: site.profile,
        origin: site.authBase,
        client: { name: "stepcode", version: "1.4.2", platform },
      },
    });
    if (!initRes.ok || !isRecord(initRes.json)) {
      throw new Error(tr("شروع ورود StepCode ناموفق بود (HTTP {status})", { status: initRes.status }));
    }
    const d = isRecord(initRes.json.data) ? initRes.json.data : initRes.json;
    if (d.status !== undefined && d.status !== 0 && d.status !== "0") {
      throw new Error(tr("شروع ورود StepCode رد شد ({detail})", { detail: str(d.message || d.msg) || d.status }));
    }
    const flowId = str(d.flow_id);
    if (!flowId) throw new Error(tr("شناسهٔ ورود StepCode دریافت نشد"));
    const url = str(d.authorize_url) || `${site.authBase}/cli-login-remote?flow_id=${encodeURIComponent(flowId)}`;
    const expiresRaw = Number(d.expires_at) || 0;
    const expiresAt = expiresRaw > 1e12 ? expiresRaw : expiresRaw > 0 ? expiresRaw * 1_000 : now() + 10 * 60_000;
    const intervalMs = Math.max(2_000, (Number(d.poll_interval_sec) || 2) * 1_000);
    const flow = { status: "pending", method, url, expiresAt, cancelled: false, timer: null };
    flows.set(accountId, flow);

    const step = async () => {
      if (flow.cancelled || flows.get(accountId) !== flow) return;
      if (now() >= flow.expiresAt) return finishFailed(flow, tr("مهلت ورود StepCode تمام شد"));
      try {
        const pollRes = await fetchJson(fetchFor(accountId), `${site.authBase}/api/stdhttp/v1/cli-login/poll/${encodeURIComponent(flowId)}`, {
          headers: { Authorization: `Bearer ${pollToken}` },
        });
        if (flow.cancelled || flows.get(accountId) !== flow) return;
        if (pollRes.ok && isRecord(pollRes.json)) {
          const pd = isRecord(pollRes.json.data) ? pollRes.json.data : pollRes.json;
          const state = str(pd.state || pd.status).toLowerCase();
          if (state === "failed" || state === "expired" || state === "rejected") {
            return finishFailed(flow, str(pd.message || pd.msg) || tr("ورود StepCode رد شد"));
          }
          if (state === "ready" || state === "succeeded" || state === "success") {
            const apiKey = str(pd.credential?.api_key || pd.credential?.apiKey || pd.api_key);
            if (!apiKey) return finishFailed(flow, tr("کلید API از StepCode دریافت نشد"));
            const uid = str(pd.uid || pd.user?.uid || pd.user?.id);
            const email = str(pd.user?.email || pd.email);
            const name = str(pd.user?.name || pd.name) || (uid ? `stepfun-${uid.slice(0, 8)}` : "");
            return finishReady(accountId, flow, apiKey, {
              email,
              name,
              uid,
              vendor: site.id,
              openaiBase: site.openaiBase,
              anthropicBase: site.anthropicBase,
            });
          }
        } else if (pollRes.status >= 400 && pollRes.status < 500 && pollRes.status !== 408 && pollRes.status !== 429) {
          return finishFailed(flow, tr("خطا در بررسی ورود StepCode (HTTP {status})", { status: pollRes.status }));
        }
      } catch {
        // transient network error; retry on next tick
      }
      if (!flow.cancelled && flows.get(accountId) === flow) {
        flow.timer = setTimeout(step, intervalMs);
        flow.timer.unref?.();
      }
    };
    flow.timer = setTimeout(step, intervalMs);
    flow.timer.unref?.();
    return publicStatus(flow);
  }

  async function exchangeOpenRouter(accountId, flow, rawInput) {
    const code = extractOpenRouterCode(rawInput);
    if (!code) throw new Error(tr("کد یا آدرس برگشتی OpenRouter معتبر نیست؛ آدرس کامل مرورگر (حاوی ?code=...) را بچسبانید."));
    const res = await fetchJson(fetchFor(accountId), "https://openrouter.ai/api/v1/auth/keys", {
      method: "POST",
      body: {
        code,
        code_verifier: flow.verifier,
        code_challenge_method: "S256",
      },
    });
    if (!res.ok || !isRecord(res.json)) {
      const detail = str(res.json?.error?.message || res.json?.message) || `HTTP ${res.status}`;
      throw new Error(tr("صدور کلید از OpenRouter رد شد ({detail})", { detail }));
    }
    const key = str(res.json.key || res.json.data?.key);
    if (!key) throw new Error(tr("کلید API در پاسخ OpenRouter نبود"));
    finishReady(accountId, flow, key, { vendor: "openrouter" });
    return publicStatus(flow);
  }

  async function startOpenRouter(accountId) {
    const { verifier, challenge } = pkce();
    let port = 3000;
    let server = null;
    const flow = {
      status: "pending",
      method: "openrouter",
      verifier,
      url: "",
      expiresAt: now() + 10 * 60_000,
      needsCodePaste: true,
      hint: tr("در صفحهٔ OpenRouter اجازهٔ ساخت کلید بدهید؛ اگر مرورگر روی دستگاه دیگری است، آدرس نهایی مرورگر (حاوی ?code=...) را در کادر زیر بچسبانید."),
      cancelled: false,
      server: null,
    };
    if (listenLoopback) {
      try {
        server = http.createServer(async (req, res) => {
          try {
            const u = new URL(req.url || "/", `http://127.0.0.1:${port}`);
            const code = str(u.searchParams.get("code"));
            if (!code) {
              res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
              res.end("Missing code parameter.");
              return;
            }
            await exchangeOpenRouter(accountId, flow, code);
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            res.end(`<!doctype html><meta charset='utf-8'><title>${tr("متصل شد")}</title><body style='font-family:sans-serif;text-align:center;padding:3rem'><h2>${tr("کلید OpenRouter صادر و ذخیره شد. می‌توانید این تب را ببندید.")}</h2></body>`);
          } catch (err) {
            finishFailed(flow, err?.message || err);
            res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("OpenRouter sign-in failed.");
          }
        });
        await new Promise((resolve, reject) => {
          server.once("error", reject);
          server.listen(0, "127.0.0.1", () => resolve());
        });
        port = server.address()?.port || 3000;
        server.unref?.();
        flow.server = server;
      } catch {
        if (server) {
          try {
            server.close();
          } catch {}
        }
      }
    }
    const callbackUrl = `http://127.0.0.1:${port}/callback`;
    flow.url = `https://openrouter.ai/auth?callback_url=${encodeURIComponent(callbackUrl)}&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256`;
    flows.set(accountId, flow);
    return publicStatus(flow);
  }

  async function startQoder(accountId, method) {
    const site = QODER_SITES[method] || QODER_SITES.qoder;
    const { verifier, challenge } = pkce();
    const nonce = crypto.randomUUID();
    const machineId = crypto.randomUUID();
    const url = `${site.web}/device/selectAccounts?challenge=${encodeURIComponent(challenge)}&challenge_method=S256&nonce=${encodeURIComponent(nonce)}&machine_id=${encodeURIComponent(machineId)}&client_id=${encodeURIComponent(site.clientId)}`;
    const expiresAt = now() + 15 * 60_000;
    const intervalMs = 2_500;
    const flow = { status: "pending", method, url, expiresAt, cancelled: false, timer: null };
    flows.set(accountId, flow);
    const uaHeaders = { "User-Agent": "Qoder" };

    const step = async () => {
      if (flow.cancelled || flows.get(accountId) !== flow) return;
      if (now() >= flow.expiresAt) return finishFailed(flow, tr("مهلت ورود Qoder تمام شد"));
      try {
        const f = fetchFor(accountId);
        const pollUrl = `${site.openApi}/api/v1/deviceToken/poll?nonce=${encodeURIComponent(nonce)}&verifier=${encodeURIComponent(verifier)}&challenge_method=S256`;
        const pollRes = await fetchJson(f, pollUrl, { headers: uaHeaders });
        if (flow.cancelled || flows.get(accountId) !== flow) return;
        if (pollRes.status === 403) return finishFailed(flow, tr("درخواست ورود Qoder توسط کاربر رد شد"));
        if (pollRes.ok && isRecord(pollRes.json)) {
          const pd = isRecord(pollRes.json.data) ? pollRes.json.data : pollRes.json;
          const deviceToken = str(pd.token || pd.access_token);
          if (deviceToken) {
            const deviceRefresh = str(pd.refresh_token || pd.refreshToken);
            const deviceExpires = parseExpiryMs(pd, now()) || now() + 55 * 60_000;
            let access = deviceToken;
            let refresh = deviceRefresh;
            let expires = deviceExpires;
            let deviceChat = false;

            const jobRes = await fetchJson(f, `${site.openApi}/api/v1/me/jobToken`, {
              method: "POST",
              headers: { ...uaHeaders, Authorization: `Bearer ${deviceToken}` },
              body: { clientId: site.clientId },
            });
            if (jobRes.ok && isRecord(jobRes.json)) {
              const jd = isRecord(jobRes.json.data) ? jobRes.json.data : jobRes.json;
              const jt = str(jd.token || jd.access_token);
              if (jt) {
                access = jt;
                refresh = str(jd.refresh_token || jd.refreshToken) || deviceRefresh;
                expires = parseExpiryMs(jd, now()) || deviceExpires;
              }
            } else if (site.id === "qoder-cn" && jobRes.status >= 400 && jobRes.status < 500) {
              deviceChat = true;
            } else if (!jobRes.ok) {
              return finishFailed(flow, tr("دریافت توکن نشست Qoder ناموفق بود (HTTP {status})", { status: jobRes.status }));
            }

            let email = "";
            let name = str(pd.user_name);
            let uid = str(pd.user_id);
            try {
              const uRes = await fetchJson(f, `${site.openApi}/api/v1/userinfo`, {
                headers: { ...uaHeaders, Authorization: `Bearer ${deviceToken}` },
              });
              if (uRes.ok && isRecord(uRes.json)) {
                const ud = isRecord(uRes.json.data) ? uRes.json.data : uRes.json;
                const rawEmail = str(ud.email);
                if (rawEmail && !/^phone_.*@phone\.local$/i.test(rawEmail)) email = rawEmail;
                name = str(ud.name || ud.nickname) || name || str(ud.security_mobile || ud.phone);
                uid = str(ud.id || ud.user_id || ud.uid) || uid;
              }
            } catch {}

            const grant = {
              oauth: "qoder",
              site: site.id,
              access,
              refresh,
              expires,
              deviceToken,
              deviceRefresh,
              deviceChat,
              machineId,
              uid: uid || null,
              email: email || null,
              name: name || null,
            };
            return finishReady(accountId, flow, JSON.stringify(grant), {
              email: grant.email,
              name: grant.name,
              uid: grant.uid,
              vendor: site.id,
              plan: site.label,
            });
          }
        }
      } catch {
        // transient network error while polling; retry until expiry
      }
      if (!flow.cancelled && flows.get(accountId) === flow) {
        flow.timer = setTimeout(step, intervalMs);
        flow.timer.unref?.();
      }
    };
    flow.timer = setTimeout(step, intervalMs);
    flow.timer.unref?.();
    return publicStatus(flow);
  }

  return {
    async start(accountId, method) {
      const spec = oauthMintMethodOf(method);
      if (!spec) throw new Error(tr("روش ورود ناشناخته: {method}", { method }));
      cleanupFlow(flows.get(accountId));
      flows.delete(accountId);
      if (method === "zcode-zai" || method === "zcode-bigmodel") return startZcode(accountId, method);
      if (method === "stepcode" || method === "stepcode-oversea") return startStepcode(accountId, method);
      if (method === "openrouter") return startOpenRouter(accountId);
      if (method === "qoder" || method === "qoder-cn") return startQoder(accountId, method);
      throw new Error(tr("روش ورود پشتیبانی نشده: {method}", { method }));
    },
    status(accountId) {
      return publicStatus(flows.get(accountId));
    },
    async submit(accountId, codeOrUrl) {
      const flow = flows.get(accountId);
      if (!flow || flow.status !== "pending") throw new Error(tr("هیچ جریان ورودی در انتظار کد نیست؛ دوباره «ورود» را بزنید."));
      if (flow.method !== "openrouter") throw new Error(tr("این روش ورود به‌صورت خودکار تأیید می‌شود و نیازی به چسباندن کد ندارد."));
      return exchangeOpenRouter(accountId, flow, codeOrUrl);
    },
    cancel(accountId) {
      const flow = flows.get(accountId);
      cleanupFlow(flow);
      flows.delete(accountId);
    },
  };
}
