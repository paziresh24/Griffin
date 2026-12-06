// Computes the broker's real capability checklist from its exposed tool map and vault key names
// (never secret values). Tells both the UI and self_check WHY a capability is missing:
// disabled by BROKER_TOOLS, missing a vault secret, or Infisical auth error.

const CAPABILITY_SPECS = [
  {
    id: "sandbox",
    label: "سندباکس و ترمینال",
    tools: ["debug_exec"],
    secrets: [],
    optional: false,
  },
  {
    id: "infisical",
    label: "سکرت‌منیجر (Infisical)",
    tools: ["infisical_projects", "infisical_list", "infisical_get"],
    secrets: ["infisical__universal-auth"],
    secretHint: "infisical__universal-auth",
    optional: false,
  },
  {
    id: "gitlab",
    label: "گیت‌لب و مخازن",
    tools: ["gitlab_version", "gitlab_projects", "gitlab_file", "git_fetch", "git_push"],
    secrets: ["gitlab__token"],
    secretHint: "gitlab__token",
    optional: false,
  },
  {
    id: "kube",
    label: "کلاسترهای کوبرنتیز و متریک",
    tools: ["kube_status", "kube_get", "kube_logs", "kube_exec", "metrics_query", "alerts_active", "pg_query"],
    secrets: ["kube__token", "ssh__griffin"],
    secretPrefix: "kube__",
    secretHint: "kube__token",
    optional: false,
  },
  {
    id: "network",
    label: "ابزارهای شبکه (DNS / HTTP / TLS)",
    tools: ["dns_lookup", "http_check", "tls_check"],
    secrets: [],
    optional: false,
  },
  {
    id: "grafana",
    label: "گرافانا",
    tools: ["grafana_search", "grafana_dashboard"],
    secrets: ["kube__token", "ssh__griffin"],
    secretPrefix: "kube__",
    secretHint: "kube__token",
    optional: true,
  },
  {
    id: "s3",
    label: "فایل‌سرور S3",
    tools: ["s3_list", "s3_get"],
    secrets: ["kube__token", "ssh__griffin"],
    secretPrefix: "kube__",
    secretHint: "kube__token",
    optional: true,
  },
  {
    id: "ssh",
    label: "دسترسی SSH به سرورها",
    tools: ["ssh_exec"],
    secrets: ["ssh__griffin"],
    secretHint: "ssh__griffin",
    optional: true,
  },
  {
    id: "mikrotik",
    label: "روترهای میکروتیک",
    tools: ["mikrotik_print"],
    secrets: [],
    secretPrefix: "mikrotik__",
    secretHint: "mikrotik__*",
    optional: true,
  },
  {
    id: "vcenter",
    label: "مرکز مجازی‌سازی vCenter",
    tools: ["vcenter_vms"],
    secrets: [],
    secretPrefix: "vcenter__",
    secretHint: "vcenter__*",
    optional: true,
  },
];

function findSecret(items, secrets, prefix) {
  for (const name of secrets || []) {
    const hit = items.find((i) => i.name === name);
    if (hit) return hit;
  }
  if (prefix) {
    const hit = items.find((i) => i.name.startsWith(prefix));
    if (hit) return hit;
  }
  return null;
}

export async function brokerCapabilities({ tools = {}, vault = null, brokerTools = "" } = {}) {
  const toolNames = new Set(Object.keys(tools).filter((k) => tools[k] && typeof tools[k].execute === "function"));
  const filterList = String(brokerTools || "").split(",").map((s) => s.trim()).filter(Boolean);
  const restricted = filterList.length > 0;
  const listed = vault?.list ? await vault.list().catch((e) => ({ backend: null, items: [], error: e.message })) : { backend: null, items: [] };
  const items = listed.items || [];
  const inf = listed.infisical || null;

  const capabilities = CAPABILITY_SPECS.map((spec) => {
    const activeTools = spec.tools.filter((name) => toolNames.has(name));
    if (!activeTools.length) {
      return {
        id: spec.id,
        label: spec.label,
        status: "disabled",
        optional: spec.optional,
        toolsCount: 0,
        secret: spec.secretHint || null,
        summary: restricted ? "در تنظیم BROKER_TOOLS غیرفعال است" : "ابزارهای این بخش در کارگزار فعال نیستند",
      };
    }

    if (spec.id === "infisical" && inf) {
      if (!inf.connected && inf.error) {
        return {
          id: spec.id,
          label: spec.label,
          status: "error",
          optional: spec.optional,
          toolsCount: activeTools.length,
          secret: spec.secretHint,
          summary: `کلید ثبت شده اما اتصال خطا داد: ${inf.error}`,
        };
      }
      if (inf.connected) {
        return {
          id: spec.id,
          label: spec.label,
          status: "ready",
          optional: spec.optional,
          toolsCount: activeTools.length,
          secret: spec.secretHint,
          source: "broker",
          summary: inf.resolvedCount
            ? `متصل (${inf.projectName || inf.projectId || "پروژهٔ پیش‌فرض"} · ${inf.resolvedCount} کلید ابزار خودکار هم‌گام شد)`
            : `متصل (${inf.projectName || inf.projectId || "پروژهٔ پیش‌فرض"})`,
        };
      }
    }

    const needsSecret = (spec.secrets && spec.secrets.length > 0) || Boolean(spec.secretPrefix);
    if (!needsSecret) {
      return {
        id: spec.id,
        label: spec.label,
        status: "ready",
        optional: spec.optional,
        toolsCount: activeTools.length,
        secret: null,
        summary: "آماده",
      };
    }

    const found = findSecret(items, spec.secrets, spec.secretPrefix);
    if (found) {
      const via = found.source === "infisical"
        ? `از Infisical (${found.infisicalKey || found.name})`
        : found.source === "openbao"
          ? "از OpenBao"
          : "در گاوصندوق کارگزار";
      return {
        id: spec.id,
        label: spec.label,
        status: "ready",
        optional: spec.optional,
        toolsCount: activeTools.length,
        secret: found.name,
        source: found.source,
        summary: `آماده (${via})`,
      };
    }

    return {
      id: spec.id,
      label: spec.label,
      status: "missing_secret",
      optional: spec.optional,
      toolsCount: activeTools.length,
      secret: spec.secretHint || null,
      summary: spec.secretHint
        ? `کلید ${spec.secretHint} تنظیم نشده است`
        : "کلید مورد نیاز تنظیم نشده است",
    };
  });

  return {
    backend: listed.backend || null,
    restricted,
    brokerTools: filterList,
    totalTools: toolNames.size,
    infisical: inf,
    vaultError: listed.error || null,
    capabilities,
  };
}
