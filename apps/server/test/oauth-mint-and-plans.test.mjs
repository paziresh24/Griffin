import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { connectTunnel } from "../src/egress.mjs";
import { createEgressFetch } from "../src/account-egress.mjs";
import { createSubscriptionAuth, parseGrant, PLANS } from "../src/subscription-auth.mjs";
import { PLAN_TRANSPORTS } from "../src/providers/plan-transports.mjs";
import { traeDeviceProof, traeTransport } from "../src/providers/trae-transport.mjs";
import { doubaoTransport, doubaoAidSign } from "../src/providers/doubao-transport.mjs";
import { createOAuthMint, mintZcodeApiKey, parseQoderOAuthGrant, refreshQoderGrant } from "../src/oauth-mint.mjs";
import { createQoderProvider, stopAllQoderDaemons } from "../src/providers/qoder.mjs";
import { CLAUDE_ENDPOINTS, endpointEnv, endpointOf } from "../src/providers/claude-endpoint.mjs";

const jsonRes = (status, body, extraHeaders = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...extraHeaders },
  });

const memSecrets = () => {
  const m = new Map();
  return {
    get: (k) => m.get(k) || "",
    set: (k, v) => m.set(k, v),
    delete: (k) => m.delete(k),
    has: (k) => m.has(k),
    m,
  };
};

test("SOCKS5 connectTunnel + createEgressFetch: authenticates RFC1928/1929 and fails closed when proxy drops", async () => {
  // 1. Start a local target HTTP server
  const target = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, path: req.url, auth: req.headers.authorization || null }));
  });
  await new Promise((r) => target.listen(0, "127.0.0.1", r));
  const targetPort = target.address().port;

  // 2. Start a minimal SOCKS5 server requiring username/password ("alice" / "s3cr3t")
  let socksConnections = 0;
  const socks = net.createServer((socket) => {
    socksConnections += 1;
    socket.on("error", () => {});
    let stage = 0;
    let buf = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (true) {
        if (stage === 0) {
          if (buf.length < 2) return;
          const nMethods = buf[1];
          if (buf.length < 2 + nMethods) return;
          const methods = buf.subarray(2, 2 + nMethods);
          buf = buf.subarray(2 + nMethods);
          assert.equal(methods.includes(0x02), true);
          // Send split-chunk greeting response to verify chunk-split safety
          socket.write(Buffer.from([0x05]));
          socket.write(Buffer.from([0x02]));
          stage = 1;
        } else if (stage === 1) {
          if (buf.length < 2) return;
          const uLen = buf[1];
          if (buf.length < 3 + uLen) return;
          const pLen = buf[2 + uLen];
          if (buf.length < 3 + uLen + pLen) return;
          const user = buf.subarray(2, 2 + uLen).toString("utf8");
          const pass = buf.subarray(3 + uLen, 3 + uLen + pLen).toString("utf8");
          buf = buf.subarray(3 + uLen + pLen);
          if (user !== "alice" || pass !== "s3cr3t") {
            socket.end(Buffer.from([0x01, 0x01]));
            return;
          }
          socket.write(Buffer.from([0x01, 0x00]));
          stage = 2;
        } else if (stage === 2) {
          if (buf.length < 5) return;
          assert.equal(buf[0], 0x05);
          assert.equal(buf[1], 0x01); // CONNECT
          const atyp = buf[3];
          let host = "";
          let offset = 4;
          if (atyp === 0x03) {
            const dLen = buf[4];
            if (buf.length < 5 + dLen + 2) return;
            host = buf.subarray(5, 5 + dLen).toString("utf8");
            offset = 5 + dLen;
          } else if (atyp === 0x01) {
            if (buf.length < 10) return;
            host = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`;
            offset = 8;
          }
          const port = buf.readUInt16BE(offset);
          const rest = buf.subarray(offset + 2);
          buf = Buffer.alloc(0);
          stage = 3;
          const upstream = net.connect(port, host === "target.local" ? "127.0.0.1" : host, () => {
            socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
            if (rest.length) upstream.write(rest);
            socket.pipe(upstream);
            upstream.pipe(socket);
          });
          upstream.on("error", () => socket.destroy());
          socket.on("error", () => upstream.destroy());
          return;
        } else {
          return;
        }
      }
    });
  });
  await new Promise((r) => socks.listen(0, "127.0.0.1", r));
  const socksPort = socks.address().port;

  try {
    const proxyUrl = `socks5://alice:s3cr3t@127.0.0.1:${socksPort}`;
    const rawSock = await connectTunnel(new URL(proxyUrl), "target.local", targetPort, 5_000);
    for (let i = 0; i < 100 && socksConnections < 1; i += 1) await new Promise((r) => setTimeout(r, 10));
    rawSock.destroy();
    assert.equal(socksConnections, 1);

    const f = createEgressFetch({ proxyUrl });
    const res = await f(`http://target.local:${targetPort}/v1/models`, {
      headers: { Authorization: "Bearer test-key" },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body, { ok: true, path: "/v1/models", auth: "Bearer test-key" });
    assert.ok(socksConnections >= 2); // +1 reachability probe (assertEgress) + tunnel

    // Close SOCKS5 server and verify createEgressFetch fails closed (never falls back to direct!)
    await new Promise((r) => socks.close(r));
    await assert.rejects(f(`http://127.0.0.1:${targetPort}/v1/models`));
  } finally {
    try { socks.close(); } catch {}
    await new Promise((r) => target.close(r));
  }
});

test("all 15 subscription plans are registered with matching PLAN_TRANSPORTS", () => {
  const expected = [
    "codex",
    "antigravity",
    "antigravity-oauth",
    "gemini-cli",
    "mimo",
    "copilot",
    "kimi",
    "kimi-ai",
    "meta",
    "xai",
    "workbuddy",
    "workbuddy-ai",
    "trae",
    "trae-cn",
    "doubaowork",
  ];
  for (const id of expected) {
    assert.ok(PLANS[id], `missing PLANS.${id}`);
    assert.ok(PLAN_TRANSPORTS[id], `missing PLAN_TRANSPORTS.${id}`);
  }
});

test("GitHub Copilot device OAuth + session token exchange + X-Initiator headers", async () => {
  const secrets = memSecrets();
  let polls = 0;
  const auth = createSubscriptionAuth({
    secrets,
    pollFloorMs: 5,
    fetchImpl: async (url) => {
      if (url.endsWith("/login/device/code")) {
        return jsonRes(200, {
          device_code: "dc-1",
          user_code: "GHCP-9999",
          verification_uri: "https://github.com/login/device",
          expires_in: 900,
          interval: 0.01,
        });
      }
      if (url.endsWith("/login/oauth/access_token")) {
        return ++polls < 2
          ? jsonRes(200, { error: "authorization_pending" })
          : jsonRes(200, { access_token: "ghu_github_oauth_token" });
      }
      if (url.endsWith("/copilot_internal/v2/token")) {
        return jsonRes(200, {
          token: "tid=copilot_session_1",
          expires_at: Math.floor(Date.now() / 1000) + 1800,
          endpoints: { api: "https://api.individual.githubcopilot.com" },
        });
      }
      if (url.endsWith("/user")) {
        return jsonRes(200, { login: "octocat", email: "octo@github.com" });
      }
      throw new Error(`unexpected ${url}`);
    },
  });

  const started = await auth.start("openai-copilot", "copilot");
  assert.equal(started.userCode, "GHCP-9999");
  for (let i = 0; i < 80 && auth.status("openai-copilot").status === "pending"; i += 1) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(auth.status("openai-copilot").status, "ready");
  const creds = await auth.credentials("openai-copilot");
  assert.equal(creds.access, "tid=copilot_session_1");

  const builtUser = PLAN_TRANSPORTS.copilot.request({ model: "claude-sonnet-4.5", messages: [{ role: "user", content: "hi" }] }, creds);
  assert.equal(builtUser.url, "https://api.individual.githubcopilot.com/chat/completions");
  assert.equal(builtUser.headers["X-Initiator"], "user");

  const builtAgent = PLAN_TRANSPORTS.copilot.request({ model: "claude-sonnet-4.5", messages: [{ role: "user", content: "hi" }, { role: "tool", content: "ok" }] }, creds);
  assert.equal(builtAgent.headers["X-Initiator"], "agent");
});

test("Kimi device OAuth + Trae ECDSA proof & SSE tool parser + Doubao Work QR & Samantha SSE", async () => {
  const secrets = memSecrets();
  const auth = createSubscriptionAuth({
    secrets,
    pollFloorMs: 5,
    fetchImpl: async (url) => {
      // Kimi
      if (url.includes("auth.kimi.com/api/oauth/device_authorization")) {
        return jsonRes(200, { user_code: "KIMI-11", device_code: "kdc", verification_uri_complete: "https://auth.kimi.com/verify?c=KIMI-11", interval: 0.01 });
      }
      if (url.includes("auth.kimi.com/api/oauth/token")) {
        return jsonRes(200, { access_token: "kimi-at", refresh_token: "kimi-rt", expires_in: 3600 });
      }
      // Trae
      if (url.endsWith("/cloudide/api/v3/trae/oauth/ExchangeToken")) {
        return jsonRes(200, {
          Result: {
            Token: "trae-jwt-1",
            RefreshToken: "trae-rt-1",
            TokenExpireAt: Date.now() + 3600_000,
            UserInfo: JSON.stringify({ UserID: "u-trae", Email: "dev@trae.ai", Host: "https://api-sg-central.trae.ai" }),
          },
        });
      }
      if (url.endsWith("/trae/api/v3/oauth/ExchangeToken")) return jsonRes(400, {});
      // Doubao Work
      if (url.includes("device_register")) return jsonRes(200, { device_id_str: "777", install_id_str: "888" });
      if (url.includes("/ttwid/register")) return new Response("{}", { status: 200, headers: { "set-cookie": "ttwid=tw1; Path=/; Domain=.doubao.com" } });
      if (url.includes("/passport/web/get_qrcode")) {
        return jsonRes(200, { data: { token: "qr-tok-1", qrcode: Buffer.from("fake-qr-png").toString("base64"), expire_time: Math.floor(Date.now() / 1000) + 120 } });
      }
      if (url.includes("/passport/web/check_qrconnect")) {
        return jsonRes(
          200,
          { data: { status: "confirmed" } },
          { "set-cookie": "sessionid=sid_doubao_123; Path=/; Domain=.doubao.com" },
        );
      }
      if (url.includes("/passport/account/info")) {
        return jsonRes(200, { data: { user_id_str: "db-u1", screen_name: "DoubaoUser" } });
      }
      if (url.includes("/alice/user/launch")) return jsonRes(200, { data: { assistant_bot_id: "bot9", country: "CN", config: { web_id: "w1" } } });
      throw new Error(`unexpected ${url}`);
    },
  });

  // 1. Kimi
  await auth.start("openai-kimi", "kimi");
  for (let i = 0; i < 60 && auth.status("openai-kimi").status === "pending"; i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.equal(auth.status("openai-kimi").status, "ready");
  assert.equal((await auth.credentials("openai-kimi")).access, "kimi-at");

  // 2. Trae callback + ECDSA P-256 device proof + SSE stream
  const traeFlow = await auth.start("openai-trae", "trae");
  assert.match(traeFlow.url, /trae\.ai\/authorization/);
  const traeDone = await auth.submit("openai-trae", "trae://trae.ai-ide/login?refreshToken=exch_tok_1");
  assert.equal(traeDone.status, "ready");
  const traeGrant = await auth.credentials("openai-trae");
  assert.equal(traeGrant.access, "trae-jwt-1");

  const proofArgs = { path: "/trae/api/v3/oauth/ExchangeToken", clientId: "cid", refresh: "rt", timestampSec: 1700000000, nonce: "n1" };
  const proofKeys = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1", publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
  const sig = traeDeviceProof({ ...proofArgs, privatePem: proofKeys.privateKey });
  const verified = crypto.verify("sha256", Buffer.from(["POST", proofArgs.path, "cid", "rt", "1700000000", "n1"].join("\n"), "utf8"), proofKeys.publicKey, Buffer.from(sig, "base64"));
  assert.equal(verified, true);

  const traeSseBody = new Response(
    [
      `event: output\ndata: ${JSON.stringify({ reasoning_content: "بررسی مسیر" })}\n\n`,
      `event: output\ndata: ${JSON.stringify({ response: 'سلام <tool_call>{"name":"dns_lookup","arguments":{"name":"example.com"}}</tool_call>' })}\n\n`,
      `event: token_usage\ndata: ${JSON.stringify({ prompt_tokens: 12, completion_tokens: 8 })}\n\n`,
      `event: done\ndata: {}\n\n`,
    ].join(""),
    { status: 200 },
  ).body;
  const traeOut = await traeTransport.consume(traeSseBody, async () => {}, { payload: { tools: [{ type: "function", function: { name: "dns_lookup" } }] } });
  assert.equal(traeOut.text.trim(), "سلام");
  assert.equal(traeOut.reasoning, "بررسی مسیر");
  assert.equal(traeOut.toolCalls.length, 1);
  assert.equal(traeOut.toolCalls[0].name, "dns_lookup");
  assert.deepEqual(traeOut.toolCalls[0].args, { name: "example.com" });

  // 3. Doubao Work QR login + Samantha patch stream
  const dbFlow = await auth.start("openai-doubao", "doubaowork");
  assert.match(dbFlow.qrImage, /^data:image\/png;base64,/);
  for (let i = 0; i < 60 && auth.status("openai-doubao").status === "pending"; i += 1) await new Promise((r) => setTimeout(r, 10));
  assert.equal(auth.status("openai-doubao").status, "ready");
  const dbGrant = await auth.credentials("openai-doubao");
  assert.match(dbGrant.access, /sid_doubao_123/);
  assert.ok(doubaoAidSign("497858", "/passport/web/get_qrcode/"));

  const samanthaStream = new Response(
    [
      `event: STREAM_CHUNK\ndata: ${JSON.stringify({
        message_id: "m1",
        patch_op: [
          { patch_object: 1, patch_type: 1, patch_value: { content_block: [{ block_id: "b1", block_type: 10040, content: { text_block: { text: "تحلیل ابزار" } } }] } },
          {
            patch_object: 1,
            patch_type: 1,
            patch_value: { content_block: [{ block_id: "b2", block_type: 10000, content: { text_block: { text: '{"tool_calls":[{"name":"http_check","arguments":{"url":"https://example.com"}}]}' } } }] },
          },
        ],
      })}\n\n`,
      `event: SSE_HEARTBEAT\ndata: {}\n\n`,
    ].join(""),
    { status: 200 },
  ).body;
  const dbOut = await doubaoTransport.consume(samanthaStream, async () => {}, {
    payload: { tools: [{ type: "function", function: { name: "http_check" } }] },
    grant: null,
  });
  assert.equal(dbOut.reasoning, "تحلیل ابزار");
  assert.equal(dbOut.text, "");
  assert.equal(dbOut.toolCalls.length, 1);
  assert.equal(dbOut.toolCalls[0].name, "http_check");
  assert.deepEqual(dbOut.toolCalls[0].args, { url: "https://example.com" });
});

test("oauth-mint: ZCode Z.ai mints personal/team API key & syncs Z.ai JWTs; StepCode & OpenRouter PKCE mint keys", async () => {
  const secrets = memSecrets();
  const mintedEvents = [];
  const mint = createOAuthMint({
    secrets,
    listenLoopback: false,
    onMinted: (id, meta) => mintedEvents.push({ id, meta }),
    fetchImpl: async (url, init) => {
      // ZCode Z.ai
      if (url === "https://zcode.z.ai/api/v1/oauth/cli/init") {
        return jsonRes(200, { code: 0, data: { flow_id: "zf-1", authorize_url: "https://zcode.z.ai/auth?f=zf-1", expires_at: Math.floor(Date.now() / 1000) + 600, poll_interval_sec: 0 } });
      }
      if (url === "https://zcode.z.ai/api/v1/oauth/cli/poll/zf-1") {
        return jsonRes(200, {
          code: 0,
          data: {
            status: "ready",
            token: "zcode_jwt_abc",
            zai: { access_token: "zai_oauth_tok" },
            user: { user_id: "u1", name: "Owner", email: "o@x.ir" },
          },
        });
      }
      if (url === "https://api.z.ai/api/auth/z/login") {
        return jsonRes(200, { code: 200, data: { access_token: "biz_jwt_xyz" } });
      }
      if (url === "https://api.z.ai/api/biz/customer/getCustomerInfo") {
        return jsonRes(200, {
          code: 0,
          data: {
            organizations: [
              { organizationId: "org1", organizationName: "默认机构", projects: [{ projectId: "proj1", projectName: "默认项目", projectType: "1" }] },
            ],
          },
        });
      }
      if (url.startsWith("https://api.z.ai/api/biz/v1/organization/org1/projects/proj1/api_keys?")) {
        return jsonRes(200, { code: 0, data: { list: [] } });
      }
      if (url === "https://api.z.ai/api/biz/v1/organization/org1/projects/proj1/api_keys" && init?.method === "POST") {
        return jsonRes(200, { code: 0, data: { apiKey: "id12345" } });
      }
      if (url === "https://api.z.ai/api/biz/v1/organization/org1/projects/proj1/api_keys/copy/id12345") {
        return jsonRes(200, { code: 0, data: { secretKey: "sec67890" } });
      }

      // StepCode Global
      if (url === "https://platform.stepfun.ai/api/stdhttp/v1/cli-login/init") {
        return jsonRes(200, { status: 0, flow_id: "sf-1", poll_interval_sec: 0, expires_at: Math.floor(Date.now() / 1000) + 600 });
      }
      if (url === "https://platform.stepfun.ai/api/stdhttp/v1/cli-login/poll/sf-1") {
        return jsonRes(200, { status: 0, state: "ready", uid: "step99", credential: { api_key: "step_key_live_1" } });
      }

      // OpenRouter PKCE
      if (url === "https://openrouter.ai/api/v1/auth/keys") {
        const parsed = JSON.parse(init.body);
        assert.equal(parsed.code, "or_code_777");
        assert.equal(parsed.code_challenge_method, "S256");
        assert.ok(parsed.code_verifier);
        return jsonRes(200, { key: "sk-or-v1-minted" });
      }
      throw new Error(`unexpected ${url}`);
    },
  });

  // 1. ZCode Z.ai
  const zFlow = await mint.start("claude-zai", "zcode-zai");
  assert.equal(zFlow.url, "https://zcode.z.ai/auth?f=zf-1");
  for (let i = 0; i < 50 && mint.status("claude-zai").status === "pending"; i += 1) await new Promise((r) => setTimeout(r, 60));
  assert.equal(mint.status("claude-zai").status, "ready");
  assert.equal(secrets.get("engine/claude-zai"), "id12345.sec67890");
  assert.equal(mintedEvents[0].meta.zcodeJwt, "zcode_jwt_abc");
  assert.equal(mintedEvents[0].meta.bizJwt, "biz_jwt_xyz");

  // 2. StepCode Global
  const sFlow = await mint.start("claude-step", "stepcode-oversea");
  assert.match(sFlow.url, /platform\.stepfun\.ai\/cli-login-remote\?flow_id=sf-1/);
  for (let i = 0; i < 50 && mint.status("claude-step").status === "pending"; i += 1) await new Promise((r) => setTimeout(r, 60));
  assert.equal(mint.status("claude-step").status, "ready");
  assert.equal(secrets.get("engine/claude-step"), "step_key_live_1");

  // 3. OpenRouter PKCE paste
  const orFlow = await mint.start("openai-or", "openrouter");
  assert.equal(orFlow.needsCodePaste, true);
  assert.match(orFlow.url, /openrouter\.ai\/auth\?/);
  const orDone = await mint.submit("openai-or", "http://127.0.0.1:3000/callback?code=or_code_777");
  assert.equal(orDone.status, "ready");
  assert.equal(secrets.get("engine/openai-or"), "sk-or-v1-minted");

  // 4. Verify StepCode & BigModel Claude Endpoints build clean env vars
  const stepEp = endpointOf({ endpoint: "stepcode-oversea" });
  const stepEnv = endpointEnv(stepEp, "step_key_live_1", "step-3.5-flash", {});
  assert.equal(stepEnv.ANTHROPIC_BASE_URL, "https://api.stepfun.ai/step_plan");
  assert.equal(stepEnv.ANTHROPIC_AUTH_TOKEN, "step_key_live_1");
  assert.ok(CLAUDE_ENDPOINTS.some((e) => e.id === "bigmodel"));
});

test("mintZcodeApiKey falls back to active team project when personal project fails", async () => {
  const key = await mintZcodeApiKey(
    async (url) => {
      if (url.endsWith("/getCustomerInfo")) {
        return jsonRes(200, {
          code: 0,
          data: {
            organizations: [
              {
                organizationId: "orgP",
                projects: [
                  { projectId: "projPersonal", projectType: "1" },
                  { projectId: "projTeam", projectType: "2" },
                ],
              },
            ],
          },
        });
      }
      if (url.includes("/projects/projPersonal/api_keys")) return jsonRes(403, { code: 403, msg: "no personal plan" });
      if (url.includes("/querySubscribeDetail")) return jsonRes(200, { code: 0, data: { status: "EFFECTIVE", state: "VALID" } });
      if (url.includes("/projects/projTeam/api_keys?")) return jsonRes(200, { code: 0, data: [{ name: "zcode-team-api-key", apiKey: "teamid" }] });
      if (url.includes("/projects/projTeam/api_keys/copy/teamid")) return jsonRes(200, { code: 0, data: "teamsecret" });
      throw new Error(`unexpected ${url}`);
    },
    { root: "https://bigmodel.cn", bizAuth: "Bearer bm_tok" },
  );
  assert.equal(key, "teamid.teamsecret");
});

test("Qoder OAuth (qoder & qoder-cn) + createQoderProvider jobToken single-flight refresh & vpcEndpoint", async () => {
  const prev = process.env.GRIFFIN_DATA;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qoder-oauth-test-"));
  process.env.GRIFFIN_DATA = dir;
  try {
    const secrets = memSecrets();
    const mint = createOAuthMint({
      secrets,
      fetchImpl: async (url) => {
        if (url.includes("openapi.qoder.com.cn/api/v1/deviceToken/poll")) {
          return jsonRes(200, { data: { token: "dev_tok_cn", refresh_token: "dev_ref_cn", user_id: "u_cn", expires_in: 3600 } });
        }
        if (url.includes("openapi.qoder.com.cn/api/v1/me/jobToken")) {
          return jsonRes(200, { data: { token: "job_tok_1", refresh_token: "job_ref_1", expires_in: 60 } });
        }
        if (url.includes("openapi.qoder.com.cn/api/v1/userinfo")) {
          return jsonRes(200, { data: { email: "phone_13800@phone.local", name: "QoderCNUser", id: "u_cn" } });
        }
        throw new Error(`unexpected ${url}`);
      },
    });

    const started = await mint.start("qoder-cn1", "qoder-cn");
    assert.match(started.url, /qoder\.cn\/device\/selectAccounts/);
    for (let i = 0; i < 60 && mint.status("qoder-cn1").status === "pending"; i += 1) {
      await new Promise((r) => setTimeout(r, 60));
    }
    assert.equal(mint.status("qoder-cn1").status, "ready");
    const grant = parseQoderOAuthGrant(secrets.get("engine/qoder-cn1"));
    assert.equal(grant.site, "qoder-cn");
    assert.equal(grant.access, "job_tok_1");
    assert.equal(grant.email, null); // synthetic phone_*@phone.local filtered out
    assert.equal(grant.name, "QoderCNUser");

    // Verify createQoderProvider passes jobToken() + vpcEndpoint + deduplicates concurrent refreshes!
    let refreshCalls = 0;
    let savedJson = "";
    let capturedDaemonOpts = null;
    const provider = createQoderProvider({
      id: "qoder-cn1",
      apiKey: secrets.get("engine/qoder-cn1"),
      onGrantSave: (next) => { savedJson = next; },
      fetchImpl: async (url) => {
        if (url.endsWith("/api/v1/jobToken/refresh")) {
          refreshCalls += 1;
          await new Promise((r) => setTimeout(r, 25));
          return jsonRes(200, { data: { token: "job_tok_2", refresh_token: "job_ref_2", expires_in: 3600 } });
        }
        throw new Error(`unexpected ${url}`);
      },
      startDaemonImpl: async (opts) => {
        capturedDaemonOpts = opts;
        return {
          async auth() { return true; },
          async accountInfo() { return null; },
          async getModels() { return [{ value: "glm51", displayName: "GLM-5.1", isEnabled: true }]; },
          async stop() {},
        };
      },
    });

    const acct = await provider.account();
    assert.equal(acct.name, "QoderCNUser");
    assert.equal(acct.method, "qoder-oauth");
    assert.equal(capturedDaemonOpts.auth.type, "jobToken");
    assert.equal(capturedDaemonOpts.vpcEndpoint, "https://openapi.qoder.com.cn");

    // Concurrent fetchJobToken calls with reason="expiring" must coalesce into ONE single-use refresh HTTP call
    const [t1, t2] = await Promise.all([
      capturedDaemonOpts.auth.fetchJobToken({ requestId: "r1", reason: "expiring" }, {}),
      capturedDaemonOpts.auth.fetchJobToken({ requestId: "r2", reason: "expiring" }, {}),
    ]);
    assert.equal(t1.token, "job_tok_2");
    assert.equal(t2.token, "job_tok_2");
    assert.equal(refreshCalls, 1);
    assert.equal(parseQoderOAuthGrant(savedJson).refresh, "job_ref_2");
  } finally {
    stopAllQoderDaemons();
    if (prev === undefined) delete process.env.GRIFFIN_DATA;
    else process.env.GRIFFIN_DATA = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
