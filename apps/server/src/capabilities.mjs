import fs from "node:fs";

// Unified capability checklist for both the UI (Settings → سیستم و سلامت → چک و تعمیر) and self_check.
// Answers «چه چیزهایی وصل است و چه چیزهایی نه (و دقیقاً چرا)» without silent missing tools.

const PLAYWRIGHT_RE = /(?:^|\/|@)playwright[-/]?mcp\b|mcp-server-playwright/i;

export function inspectMcpServers(mcpServers, { exists = fs.existsSync, hasBuiltinBrowser = true } = {}) {
  const list = mcpServers?.list?.() || [];
  const issues = [];
  for (const s of list) {
    if (s.type !== "stdio") continue;
    const cmd = String(s.command || "").trim();
    const args = Array.isArray(s.args) ? s.args.map(String) : [];
    const joined = [cmd, ...args].join(" ");
    if (cmd.startsWith("/") && !exists(cmd)) {
      issues.push({
        name: s.name,
        issue: "missing_binary",
        message: `فایل اجرایی پیدا نشد: ${cmd}`,
      });
      continue;
    }
    const execIdx = args.findIndex((a) => a === "--executable-path" || a === "--browser-executable-path");
    const execPath = execIdx >= 0 ? args[execIdx + 1] : null;
    if (execPath && execPath.startsWith("/") && !exists(execPath)) {
      issues.push({
        name: s.name,
        issue: "missing_browser",
        message: `مسیر مرورگر در تنظیمات این MCP وجود ندارد: ${execPath}`,
      });
      continue;
    }
    if (hasBuiltinBrowser && PLAYWRIGHT_RE.test(joined)) {
      issues.push({
        name: s.name,
        issue: "duplicate_browser",
        message: "تکراری با مرورگر داخلی گریفین (browser_open)؛ بهتر است حذف شود",
      });
    }
  }
  return {
    total: list.length,
    healthy: Math.max(0, list.length - issues.length),
    issues,
  };
}

const BROKER_STATUS_TO_LEVEL = {
  ready: "ready",
  missing_secret: "warn",
  disabled: "off",
  error: "error",
};

export function buildCapabilities({
  engines = [],
  integrations = [],
  mcpServers = null,
  brokerCaps = null,
  networkPeers = [],
  exists = fs.existsSync,
} = {}) {
  const items = [];

  // 1. AI engines
  const workingEngines = engines.filter((e) => e.ok).length;
  const totalEngines = engines.length;
  items.push({
    id: "engines",
    label: "موتورهای هوش مصنوعی",
    status: workingEngines > 0 ? "ready" : "error",
    optional: false,
    summary: workingEngines > 0
      ? `${workingEngines} از ${totalEngines} موتور آماده است`
      : "هیچ موتور فعالی آماده نیست",
    action: workingEngines > 0 ? null : { label: "تنظیم موتورها", href: "#/settings/providers" },
  });

  // 2. Broker-backed capabilities (sandbox, infisical, gitlab, kube, network, optional platform tools)
  const brokerOk = Boolean(brokerCaps && brokerCaps.ok !== false && Array.isArray(brokerCaps.capabilities));
  const sandboxCap = brokerOk ? brokerCaps.capabilities.find((c) => c.id === "sandbox") : null;
  const hasBuiltinBrowser = sandboxCap?.status === "ready";

  if (!brokerOk) {
    items.push({
      id: "broker",
      label: "کارگزار ابزارها (گیت‌لب، کلاستر، سندباکس، Infisical)",
      status: "error",
      optional: false,
      summary: brokerCaps?.error ? `کارگزار در دسترس نیست: ${brokerCaps.error}` : "کارگزار ابزارها در دسترس نیست",
      action: { label: "سکرت‌ها", href: "#/settings/secrets" },
    });
  } else {
    for (const c of brokerCaps.capabilities) {
      const status = BROKER_STATUS_TO_LEVEL[c.status] || "off";
      let action = null;
      if (c.status === "missing_secret" || c.status === "error") {
        action = { label: c.id === "infisical" ? "اتصال Infisical" : "تنظیم کلید", href: "#/settings/secrets" };
      }
      items.push({
        id: c.id,
        label: c.label,
        status,
        optional: Boolean(c.optional),
        secret: c.secret || null,
        summary: c.summary,
        action,
      });
      // Place built-in browser right after sandbox so users see they already have a real browser.
      if (c.id === "sandbox") {
        items.push({
          id: "browser",
          label: "مرورگر داخلی (Playwright)",
          status: hasBuiltinBrowser ? "ready" : "off",
          optional: false,
          summary: hasBuiltinBrowser
            ? "آماده در سندباکس (browser_open — بدون نیاز به MCP جداگانه)"
            : "غیرفعال (به سندباکس نیاز دارد)",
          action: null,
        });
      }
    }
  }

  // 3. Messengers (Telegram / Bale)
  const enabledInt = integrations.filter((i) => i.enabled);
  const readyInt = enabledInt.filter((i) => i.status?.state === "connected" || i.status?.state === "ready" || i.status?.state === "ok");
  const brokenInt = enabledInt.filter((i) => ["error", "unavailable", "stopped"].includes(i.status?.state));
  items.push({
    id: "messengers",
    label: "پیام‌رسان‌ها (تلگرام / بله)",
    status: readyInt.length > 0 && brokenInt.length === 0 ? "ready" : enabledInt.length === 0 ? "off" : brokenInt.length > 0 ? "warn" : "ready",
    optional: false,
    summary: enabledInt.length === 0
      ? "هیچ پیام‌رسانی متصل نیست"
      : brokenInt.length > 0
        ? `${readyInt.length} وصل · ${brokenInt.length} قطع (${brokenInt.map((i) => i.name).join("، ")})`
        : `${readyInt.length || enabledInt.length} اتصال فعال`,
    action: enabledInt.length === 0 || brokenInt.length > 0 ? { label: "اتصال‌ها", href: "#/settings/connections" } : null,
  });

  // 4. MCP servers (with duplicate / missing binary detection)
  const mcp = inspectMcpServers(mcpServers, { exists, hasBuiltinBrowser });
  items.push({
    id: "mcp",
    label: "سرورهای MCP",
    status: mcp.issues.length > 0 ? "warn" : mcp.total > 0 ? "ready" : "off",
    optional: true,
    summary: mcp.total === 0
      ? "سرور MCP اضافی ثبت نشده"
      : mcp.issues.length > 0
        ? `${mcp.healthy} سالم · ${mcp.issues.length} نیازمند اصلاح (${mcp.issues.map((x) => `${x.name}: ${x.message}`).join("؛ ")})`
        : `${mcp.total} سرور متصل`,
    action: mcp.issues.length > 0 ? { label: "مدیریت MCP", href: "#/settings/mcp" } : null,
  });

  // 5. Agents network
  const readyPeers = networkPeers.filter((p) => p.status?.state === "ready").length;
  items.push({
    id: "network_agents",
    label: "شبکهٔ ایجنت‌های همکاران",
    status: readyPeers > 0 ? "ready" : networkPeers.length > 0 ? "warn" : "off",
    optional: true,
    summary: networkPeers.length === 0
      ? "همتایی متصل نیست"
      : `${readyPeers} از ${networkPeers.length} ایجنت همکار آماده است`,
    action: null,
  });

  const requiredProblems = items.filter((i) => !i.optional && (i.status === "error" || i.status === "warn" || i.status === "off")).length;
  return {
    ok: requiredProblems === 0,
    brokerReachable: brokerOk,
    brokerRestricted: Boolean(brokerCaps?.restricted),
    brokerTools: brokerCaps?.brokerTools || [],
    infisical: brokerCaps?.infisical || null,
    items,
    mcpIssues: mcp.issues,
  };
}
