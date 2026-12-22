import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowRight,
  Boxes,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Loader2,
  Package,
  Plus,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  Terminal,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "../api.js";
import { useAuthMe } from "../auth-me.js";
import { isRtl, locale, t } from "../i18n.js";
import { Dialog } from "radix-ui";
import { ACP_LOGO, EngineLogo } from "./EngineLogo.jsx";
import { ProbeResult, ProxyStep } from "./Setup.jsx";
import { ClaudeSignin, OAuthMintSignin, PlanSignin } from "./Providers.jsx";

const OAUTH_SAFE_ITEMS = [
  {
    id: "oauth-claude",
    tab: "oauth",
    group: "safe",
    title: "Claude (Pro / Max / Team)",
    subtitle: t("ورود رسمی با برنامهٔ Claude Code در پوشهٔ مجزای هر اکانت (همراه با سهمیه و نشست کامل)"),
    badge: t("CLI رسمی"),
    logo: "claude",
    flowType: "claude",
    kind: "claude",
  },
  {
    id: "oauth-codex-cli",
    tab: "oauth",
    group: "safe",
    title: t("ChatGPT — Codex CLI رسمی"),
    subtitle: t("ورود و اجرای درخواست‌ها با باینری رسمی codex app-server شرکت OpenAI"),
    badge: t("باینری رسمی"),
    logo: "codex",
    flowType: "plan",
    kind: "openai",
    plan: "codex",
    transport: "cli",
  },
  {
    id: "oauth-antigravity-agy",
    tab: "oauth",
    group: "safe",
    title: t("Google Antigravity (باینری رسمی agy)"),
    subtitle: t("ورود و اجرا از طریق برنامهٔ رسمی ACP گوگل (نیازمند اشتراک Google AI Pro/Ultra)"),
    badge: t("ACP رسمی"),
    logo: "antigravity",
    flowType: "plan",
    kind: "openai",
    plan: "antigravity",
  },
  {
    id: "oauth-google-ultra",
    tab: "oauth",
    group: "safe",
    title: t("Google AI Ultra (باینری رسمی OpenCode)"),
    subtitle: t("ورود رسمی گوگل برای برنامه‌های دیگر؛ Gemini 4 از سهمیهٔ ماهانهٔ پلن Ultra، بدون نیاز به Antigravity"),
    badge: t("باینری رسمی"),
    logo: "gemini",
    flowType: "plan",
    kind: "openai",
    plan: "google-ultra",
    riskNote: t("گوگل درخواست‌های این پلن را برای بهبود مدل‌هایش نگه می‌دارد و ممکن است افراد آن‌ها را بخوانند؛ برای کد یا دادهٔ محرمانه به کار نبرید."),
  },
  {
    id: "oauth-zcode-zai",
    tab: "oauth",
    group: "safe",
    title: t("ZCode — Z.ai (صدور خودکار کلید GLM)"),
    subtitle: t("ورود OAuth به Z.ai، ساخت خودکار کلید API از پروژهٔ شخصی/تیمی و فعال‌سازی کارت‌های ریست سهمیه"),
    badge: t("صدور کلید + ریست"),
    logo: "zai",
    flowType: "mint",
    mintMethod: "zcode-zai",
    supportsHarnessToggle: true,
    defaultHarness: "claude",
    claudeEndpoint: "zai",
    openaiPreset: "zai",
  },
  {
    id: "oauth-zcode-bigmodel",
    tab: "oauth",
    group: "safe",
    title: t("ZCode — BigModel CN (GLM چین)"),
    subtitle: t("ورود OAuth به حساب Zhipu BigModel چین و صدور خودکار کلید API کدنویسی"),
    badge: t("صدور کلید"),
    logo: "zai",
    flowType: "mint",
    mintMethod: "zcode-bigmodel",
    supportsHarnessToggle: true,
    defaultHarness: "claude",
    claudeEndpoint: "bigmodel",
    openaiPreset: "bigmodel",
  },
  {
    id: "oauth-openrouter",
    tab: "oauth",
    group: "safe",
    title: "OpenRouter (OAuth PKCE)",
    subtitle: t("صدور مستقیم کلید API از OpenRouter با پروتکل استاندارد PKCE بدون کپی دستی کلید"),
    badge: t("PKCE رسمی"),
    logo: "openrouter",
    flowType: "mint",
    mintMethod: "openrouter",
    supportsHarnessToggle: true,
    defaultHarness: "openai",
    claudeEndpoint: "openrouter",
    openaiPreset: "openrouter",
  },
  {
    id: "oauth-stepcode-oversea",
    tab: "oauth",
    group: "safe",
    title: "StepCode Global (StepFun AI)",
    subtitle: t("ورود CLI رسمی StepFun جهانی (platform.stepfun.ai) و دریافت خودکار کلید step_plan"),
    badge: t("صدور کلید"),
    logo: "stepcode",
    flowType: "mint",
    mintMethod: "stepcode-oversea",
    supportsHarnessToggle: true,
    defaultHarness: "claude",
    claudeEndpoint: "stepcode-oversea",
    openaiPreset: "stepcode-oversea",
  },
  {
    id: "oauth-stepcode-cn",
    tab: "oauth",
    group: "safe",
    title: t("StepCode CN (StepFun چین)"),
    subtitle: t("ورود CLI رسمی StepFun چین (platform.stepfun.com) و دریافت خودکار کلید step_plan"),
    badge: t("صدور کلید"),
    logo: "stepcode",
    flowType: "mint",
    mintMethod: "stepcode",
    supportsHarnessToggle: true,
    defaultHarness: "claude",
    claudeEndpoint: "stepcode",
    openaiPreset: "stepcode",
  },
  {
    id: "oauth-qoder",
    tab: "oauth",
    group: "safe",
    title: t("Qoder OAuth (.com و .cn)"),
    subtitle: t("ورود مستقیم مرورگری روی Qoder Agent SDK رسمی با jobToken و تمدید خودکار نشست"),
    badge: t("SDK رسمی"),
    logo: "qoder",
    flowType: "mint",
    kind: "qoder",
    mintMethod: "qoder",
    allowQoderSiteSwitch: true,
  },
];

const OAUTH_DIRECT_ITEMS = [
  {
    id: "oauth-copilot",
    tab: "oauth",
    group: "direct",
    title: "GitHub Copilot",
    subtitle: t("ورود با کد دستگاه GitHub و تبدیل خودکار به توکن نشست Copilot (مدل‌های Claude، GPT و Gemini)"),
    badge: "Device Code",
    logo: "copilot",
    flowType: "plan",
    kind: "openai",
    plan: "copilot",
    riskNote: t("این روش کلاینت IDE گیت‌هاب کوپایلت را شبیه‌سازی می‌کند. استفادهٔ سنگین یا خودکار از آی‌پی دیتاسنتر ممکن است باعث محدودیت اشتراک Copilot شود؛ تنظیم پروکسی ثابت توصیه می‌شود."),
  },
  {
    id: "oauth-kimi",
    tab: "oauth",
    group: "direct",
    title: "Kimi Coding (.com)",
    subtitle: t("ورود با کد دستگاه به اشتراک Kimi Coding (مدل‌های kimi-for-coding و k2.5)"),
    badge: "Device Code",
    logo: "kimi",
    flowType: "plan",
    kind: "openai",
    plan: "kimi",
    riskNote: t("اتصال مستقیم OAuth با شناسهٔ کلاینت Kimi CLI؛ در صورت استفاده از چند سرور مختلف، یک آی‌پی خروجی ثابت برای اکانت تعریف کنید."),
  },
  {
    id: "oauth-kimi-ai",
    tab: "oauth",
    group: "direct",
    title: "Kimi Coding Global (.ai)",
    subtitle: t("ورود با کد دستگاه به نسخهٔ بین‌المللی Kimi (auth.kimi.ai)"),
    badge: "Device Code",
    logo: "kimi",
    flowType: "plan",
    kind: "openai",
    plan: "kimi-ai",
    riskNote: t("اتصال مستقیم OAuth نسخهٔ جهانی Kimi CLI؛ تنظیم آی‌پی ثابت برای پایداری نشست توصیه می‌شود."),
  },
  {
    id: "oauth-codex-direct",
    tab: "oauth",
    group: "direct",
    title: t("ChatGPT Codex (اتصال مستقیم OAuth)"),
    subtitle: t("اتصال مستقیم HTTP به بک‌اند Codex بدون اجرای باینری codex app-server"),
    badge: t("OAuth مستقیم"),
    logo: "codex",
    flowType: "plan",
    kind: "openai",
    plan: "codex",
    transport: "",
    riskNote: t("در این حالت درخواست‌ها مستقیماً بدون باینری رسمی OpenAI ارسال می‌شوند. اگر محدودیت خاصی ندارید، گزینهٔ «Codex CLI رسمی» در بخش بالا امن‌تر است."),
  },
  {
    id: "oauth-antigravity-direct",
    tab: "oauth",
    group: "direct",
    title: t("Google Antigravity (اتصال مستقیم OAuth)"),
    subtitle: t("اتصال مستقیم به Cloud Code Assist گوگل بدون باینری agy (مشابه CLIProxyAPI)"),
    badge: t("ریسک بالا"),
    logo: "antigravity",
    flowType: "plan",
    kind: "openai",
    plan: "antigravity-oauth",
    riskNote: t("هشدار جدی: گوگل حساسیت بالایی روی کلاینت‌های مستقیم Cloud Code Assist دارد و ممکن است دسترسی اکانت را مسدود کند. فقط با آی‌پی ثابت تمیز و با پذیرش کامل ریسک استفاده کنید."),
  },
  {
    id: "oauth-gemini-cli",
    tab: "oauth",
    group: "direct",
    title: t("Google Gemini CLI (اتصال مستقیم OAuth)"),
    subtitle: t("استفاده از سهمیهٔ OAuth کلاینت Gemini CLI به‌صورت مستقیم روی پروتکل Cloud Code"),
    badge: t("OAuth مستقیم"),
    logo: "geminicli",
    flowType: "plan",
    kind: "openai",
    plan: "gemini-cli",
    riskNote: t("ارسال درخواست مستقیم خارج از باینری رسمی Gemini CLI ممکن است خلاف شرایط استفادهٔ خودکار گوگل تلقی شود؛ پروکسی اختصاصی توصیه می‌شود."),
  },
  {
    id: "oauth-xai",
    tab: "oauth",
    group: "direct",
    title: "xAI Grok CLI",
    subtitle: t("ورود با کد دستگاه xAI برای دسترسی اشتراکی به مدل‌های Grok-4 و Grok-4.20"),
    badge: "Device Code",
    logo: "xai",
    flowType: "plan",
    kind: "openai",
    plan: "xai",
    riskNote: t("اتصال مستقیم با شناسهٔ OAuth کلاینت Grok CLI؛ استفاده با آی‌پی ثابت و غیرمشترک توصیه می‌شود."),
  },
  {
    id: "oauth-meta",
    tab: "oauth",
    group: "direct",
    title: "Meta Muse (Llama)",
    subtitle: t("ورود دستگاهی Meta AI برای استفاده از مدل‌های Muse Spark و Llama"),
    badge: "Device Code",
    logo: "meta",
    flowType: "plan",
    kind: "openai",
    plan: "meta",
    riskNote: t("اتصال از طریق جریان OAuth دستگاهی Meta؛ آی‌پی ایران فیلتر است و باید از پروکسی ثابت خارج از کشور عبور کند."),
  },
  {
    id: "oauth-trae",
    tab: "oauth",
    group: "direct",
    title: t("ByteDance Trae (.ai جهانی)"),
    subtitle: t("ورود مرورگری به اشتراک IDE Trae با تولید خودکار گواهی دستگاه ECDSA P-256"),
    badge: "Trae Wire",
    logo: "trae",
    flowType: "plan",
    kind: "openai",
    plan: "trae",
    riskNote: t("این روش پروتکل داخلی IDE Trae را شبیه‌سازی می‌کند و ممکن است حساب Trae شما را در معرض محدودیت یا مسدودی قرار دهد."),
  },
  {
    id: "oauth-trae-cn",
    tab: "oauth",
    group: "direct",
    title: t("ByteDance Trae CN (.cn چین)"),
    subtitle: t("ورود مرورگری به نسخهٔ چین IDE Trae (trae.cn)"),
    badge: "Trae CN",
    logo: "trae",
    flowType: "plan",
    kind: "openai",
    plan: "trae-cn",
    riskNote: t("شبیه‌سازی پروتکل داخلی IDE Trae نسخهٔ چین؛ با مسئولیت کاربر و ترجیحاً با آی‌پی ثابت استفاده شود."),
  },
  {
    id: "oauth-doubaowork",
    tab: "oauth",
    group: "direct",
    title: "ByteDance Doubao Work",
    subtitle: t("ورود با اسکن کد QR در اپلیکیشن Doubao و اجرای مدل‌های Seed از طریق پروتکل Samantha"),
    badge: t("اسکن QR"),
    logo: "doubaowork",
    flowType: "plan",
    kind: "openai",
    plan: "doubaowork",
    riskNote: t("متصل به نشست وب Doubao Work؛ تغییر آی‌پی یا استفادهٔ هم‌زمان سنگین ممکن است نشست را باطل یا حساب را محدود کند."),
  },
  {
    id: "oauth-workbuddy",
    tab: "oauth",
    group: "direct",
    title: "Tencent WorkBuddy (CN)",
    subtitle: t("ورود مرورگری به اشتراک Tencent Copilot نسخهٔ چین (copilot.tencent.com)"),
    badge: t("ورود مرورگر"),
    logo: "workbuddy",
    flowType: "plan",
    kind: "openai",
    plan: "workbuddy",
    riskNote: t("شبیه‌سازی پلاگین کدنویسی Tencent WorkBuddy؛ ممکن است مشمول محدودیت‌های استفادهٔ غیررسمی شود."),
  },
  {
    id: "oauth-workbuddy-ai",
    tab: "oauth",
    group: "direct",
    title: "Tencent CodeBuddy Global (.ai)",
    subtitle: t("ورود مرورگری به نسخهٔ جهانی CodeBuddy (codebuddy.ai)"),
    badge: t("ورود مرورگر"),
    logo: "workbuddy",
    flowType: "plan",
    kind: "openai",
    plan: "workbuddy-ai",
    riskNote: t("شبیه‌سازی پلاگین CodeBuddy Global؛ استفاده با پروکسی ثابت توصیه می‌شود."),
  },
  {
    id: "oauth-mimo",
    tab: "oauth",
    group: "direct",
    title: "Xiaomi MiMo",
    subtitle: t("ورود با حساب یا اسکن QR شیائومی (مدل‌های ۱ میلیون توکنی در پروفایل ایزوله)"),
    badge: t("QR · ایزوله"),
    logo: "mimo",
    flowType: "plan",
    kind: "openai",
    plan: "mimo",
    forcedIsolated: true,
    riskNote: t("نشست وب Xiaomi MiMo به‌طور پیش‌فرض در حالت ایزوله (بدون دسترسی به شل و اسرار سرور) اجرا می‌شود."),
  },
];

const API_KEY_ITEMS = [
  {
    id: "key-claude",
    tab: "apikey",
    title: t("Anthropic Claude (کلید رسمی API)"),
    subtitle: t("اجرای کامل Claude Code با کلید sk-ant-api03 (پرداخت به‌ازای مصرف، بدون محدودیت هم‌زمانی اشتراک)"),
    logo: "claude",
    kind: "claude",
    placeholder: "sk-ant-api03-...",
  },
  {
    id: "key-zai-claude",
    tab: "apikey",
    title: t("Z.ai — GLM Coding Plan (روی موتور Claude Code)"),
    subtitle: t("اجرای GLM-5.4 / 5.3 با تمام ابزارها، مهارت‌ها و حافظهٔ Claude Code روی پایانهٔ Anthropic-compatible"),
    badge: t("پیشنهادی برای GLM"),
    logo: "zai",
    kind: "claude",
    endpoint: "zai",
    placeholder: t("کلید API از z.ai..."),
  },
  {
    id: "key-zai-openai",
    tab: "apikey",
    title: t("Z.ai — GLM Coding Plan (سازگار با OpenAI)"),
    subtitle: t("اتصال سبک OpenAI-compatible به api.z.ai/api/coding/paas/v4 با امکان چرخش کلید"),
    logo: "zai",
    kind: "openai",
    preset: "zai",
    defaultModel: "glm-5.4",
  },
  {
    id: "key-bigmodel-claude",
    tab: "apikey",
    title: t("BigModel CN — GLM (روی موتور Claude Code)"),
    subtitle: t("پایانهٔ open.bigmodel.cn/api/anthropic روی موتور کامل Claude Code"),
    logo: "zai",
    kind: "claude",
    endpoint: "bigmodel",
  },
  {
    id: "key-stepcode-claude",
    tab: "apikey",
    title: t("StepCode Global / CN (کلید API)"),
    subtitle: t("اتصال به StepFun StepCode روی موتور Claude Code یا OpenAI-compatible"),
    logo: "stepcode",
    kind: "claude",
    endpoint: "stepcode-oversea",
    allowStepRegionToggle: true,
  },
  {
    id: "key-openai",
    tab: "apikey",
    title: t("OpenAI (کلید رسمی API)"),
    subtitle: t("اتصال مستقیم به api.openai.com/v1 برای مدل‌های GPT-5.4، o3 و GPT-4.1"),
    logo: "openai",
    kind: "openai",
    preset: "openai",
    defaultModel: "gpt-5.4",
    placeholder: "sk-proj-...",
  },
  {
    id: "key-openrouter",
    tab: "apikey",
    title: t("OpenRouter (کلید API)"),
    subtitle: t("دسترسی به صدها مدل (Claude، Gemini، DeepSeek، Qwen) با یک کلید sk-or-v1"),
    logo: "openrouter",
    kind: "openai",
    preset: "openrouter",
    placeholder: "sk-or-v1-...",
  },
  {
    id: "key-synthetic",
    tab: "apikey",
    title: t("Synthetic.new (روی موتور Claude Code)"),
    subtitle: t("پایانهٔ Anthropic-compatible سرویس Synthetic با قفل خودکار سهمیهٔ هفتگی"),
    logo: "synthetic",
    kind: "claude",
    endpoint: "synthetic",
  },
  {
    id: "key-opencode-go",
    tab: "apikey",
    title: "OpenCode Go",
    subtitle: t("اشتراک مدل‌های کدنویسی باز (opencode.ai/inference/go/v1) با هدر نشست پایدار"),
    logo: "opencode",
    kind: "openai",
    preset: "opencode-go",
    defaultModel: "kimi-k3.1-pro",
  },
  {
    id: "key-qoder-pat",
    tab: "apikey",
    title: t("Qoder (توکن دسترسی شخصی PAT)"),
    subtitle: t("اتصال با Personal Access Token از qoder.com/account/integrations"),
    logo: "qoder",
    kind: "qoder",
    helpUrl: "https://qoder.com/account/integrations",
    helpLabel: t("ساخت توکن در qoder.com"),
  },
  {
    id: "key-cursor",
    tab: "apikey",
    title: t("Cursor (کلید API)"),
    subtitle: t("اجرای ایجنت Cursor با کلید حساب (نیازمند مسیر خروجی بدون تحریم)"),
    logo: "cursor",
    kind: "cursor",
  },
  {
    id: "key-codex-custom",
    tab: "apikey",
    title: t("Codex CLI با آدرس و کلید سفارشی"),
    subtitle: t("اجرای باینری رسمی codex در برابر سرویس‌های سازگار با Responses API"),
    logo: "codex",
    kind: "openai",
    codexCli: true,
    customUrl: true,
    defaultModel: "gpt-5.4",
  },
  {
    id: "key-custom-openai",
    tab: "apikey",
    title: t("سرویس دلخواه OpenAI-Compatible"),
    subtitle: t("هر درگاه سازگار با /v1/chat/completions (vLLM، LiteLLM، گیت‌وی سازمانی و …) با کشف زندهٔ مدل‌ها"),
    logo: "openai",
    kind: "openai",
    customUrl: true,
  },
  {
    id: "key-custom-claude",
    tab: "apikey",
    title: t("سرویس دلخواه Anthropic-Compatible"),
    subtitle: t("اجرای Claude Code روی هر آدرس سازگار با /v1/messages با تنظیم مدل اصلی و کوچک"),
    logo: "claude",
    kind: "claude",
    endpoint: "custom",
    customClaude: true,
  },
];

const FREE_ITEMS = [
  {
    id: "free-ollama",
    tab: "free",
    title: t("Ollama (مدل‌های محلی سرور)"),
    subtitle: t("اتصال به Ollama روی همین سرور یا شبکهٔ داخلی بدون نیاز به کلید واقعی"),
    badge: t("محلی"),
    logo: "ollama",
    kind: "openai",
    preset: "ollama",
    defaultBaseUrl: "http://host.docker.internal:11434/v1",
    keyOptional: true,
    defaultKeyIfEmpty: "ollama",
  },
  {
    id: "free-opencode-cli",
    tab: "free",
    title: t("OpenCode CLI (رایگان)"),
    subtitle: t("اجرای مستقیم باینری OpenCode بدون نیاز به کلید API یا ثبت‌نام (ایزوله)"),
    badge: t("بدون کلید"),
    logo: "opencode",
    kind: "opencode",
    keyOptional: true,
    forcedIsolated: true,
  },
  {
    id: "free-kilo",
    tab: "free",
    title: t("Kilo Gateway (رایگان)"),
    subtitle: t("درگاه رایگان Kilo بدون نیاز به کلید API (پروفایل ایزوله)"),
    badge: t("بدون کلید"),
    logo: "openai",
    kind: "openai",
    preset: "kilo-free",
    keyOptional: true,
    forcedIsolated: true,
  },
  {
    id: "free-aistudio",
    tab: "free",
    title: t("Google AI Studio (کلید رایگان Gemini)"),
    subtitle: t("پایدارترین روش رایگان گوگل؛ پشتیبانی از چرخش خودکار بین چند کلید روی خطای ۴۲۹"),
    badge: t("پیشنهادی رایگان"),
    logo: "geminicli",
    kind: "openai",
    preset: "gemini-aistudio",
    multiKeyDefault: true,
    forcedIsolated: true,
    helpUrl: "https://aistudio.google.com/apikey",
    helpLabel: t("دریافت کلید از AI Studio"),
  },
  {
    id: "free-groq",
    tab: "free",
    title: t("Groq (سریع و رایگان)"),
    subtitle: t("اجرای فوق‌سریع مدل‌های باز با کلید رایگان console.groq.com و چرخش چندکلیدی"),
    badge: t("چندکلیدی"),
    logo: "openai",
    kind: "openai",
    preset: "groq",
    multiKeyDefault: true,
    forcedIsolated: true,
  },
  {
    id: "free-nvidia",
    tab: "free",
    title: t("NVIDIA NIM (رایگان)"),
    subtitle: t("کاتالوگ مدل‌های کدنویسی NVIDIA با پشتیبانی از چند کلید هم‌زمان"),
    badge: t("چندکلیدی"),
    logo: "openai",
    kind: "openai",
    preset: "nvidia-nim",
    multiKeyDefault: true,
    forcedIsolated: true,
  },
  {
    id: "free-openrouter",
    tab: "free",
    title: t("OpenRouter Free (فقط مدل‌های رایگان)"),
    subtitle: t("فیلتر خودکار روی مدل‌های :free در OpenRouter تا هیچ هزینه‌ای کسر نشود"),
    badge: t("ایزوله"),
    logo: "openrouter",
    kind: "openai",
    preset: "openrouter-free",
    multiKeyDefault: true,
    forcedIsolated: true,
  },
  {
    id: "free-mistral",
    tab: "free",
    title: "Mistral Free (Codestral / Devstral)",
    subtitle: t("طرح رایگان Mistral La Plateforme با پشتیبانی از چرخش کلید"),
    badge: t("چندکلیدی"),
    logo: "openai",
    kind: "openai",
    preset: "mistral-free",
    multiKeyDefault: true,
    forcedIsolated: true,
  },
  {
    id: "free-github-models",
    tab: "free",
    title: t("GitHub Models (رایگان)"),
    subtitle: t("استفاده از مدل‌های GPT-4.1 و DeepSeek با یک Personal Access Token سادهٔ گیت‌هاب"),
    badge: t("رایگان"),
    logo: "copilot",
    kind: "openai",
    preset: "github-models",
    multiKeyDefault: true,
    forcedIsolated: true,
  },
  {
    id: "free-gemini-web",
    tab: "free",
    title: t("Gemini Web (کوکی مرورگر — آزمایشی)"),
    subtitle: t("اتصال با کوکی نشست gemini.google.com از طریق سایدکار داخلی (ایزوله)"),
    badge: t("آزمایشی"),
    logo: "geminicli",
    kind: "openai",
    preset: "gemini-web",
    forcedIsolated: true,
    riskNote: t("توجه: کوکی Gemini Web به آی‌پی مرورگر بسته است و معمولاً پس از چرخش ۶۰ دقیقه‌ای منقضی می‌شود. برای کار پایدار، «Google AI Studio» پیشنهاد می‌شود."),
  },
  {
    id: "free-gemini-web2api",
    tab: "free",
    title: t("Gemini Web 2 (بدون کوکی)"),
    subtitle: t("چت و ابزار با gemini.google.com از طریق gemini-web2api؛ بدون حساب و کوکی (کوکی اختیاری)"),
    badge: t("آزمایشی"),
    logo: "geminicli",
    kind: "openai",
    preset: "gemini-web2api",
    forcedIsolated: true,
    keyOptional: true,
    riskNote: t("ساخت تصویر و ویدیو ندارد. گوگل ممکن است درخواست‌های زیاد را کند یا مسدود کند."),
  },
  {
    id: "free-gemini-web3",
    tab: "free",
    title: t("Gemini Web 3 (مرورگر، آزمایشی)"),
    subtitle: t("Gemini 4 با کوکی حساب، از راه یک Chromium واقعی روی همین سرور؛ فقط متن"),
    badge: t("آزمایشی"),
    logo: "geminicli",
    kind: "openai",
    preset: "gemini-web3",
    forcedIsolated: true,
    riskNote: t("کند است (۳۰ تا ۶۰ ثانیه برای هر پاسخ) و گاهی خطا می‌دهد. پروکسی را «direct» بگذارید: از آی‌پی خود سرور پذیرفته شد، ولی از خروجی قلعه نه. برای کار پایدار، Antigravity یا Google AI Studio بهتر است."),
  },
];

// The list (owner 2026-12-21: «هر موتور خیلی توضیح داره»): one short row per engine — a name, a line
// of at most eight words and a tag. The long subtitle and any risk note show on the engine's own next step.
const TAGS = {
  sub: { label: t("اشتراک"), cls: "bg-primary/10 text-primary" },
  key: { label: t("کلید API"), cls: "bg-muted text-muted-foreground" },
  free: { label: t("رایگان"), cls: "bg-ok/12 text-ok" },
  local: { label: t("محلی"), cls: "border text-muted-foreground" },
};
const ROWS = {
  "oauth-claude": ["Claude", t("اشتراک Pro یا Max، ورود با حساب"), "sub"],
  "oauth-codex-cli": ["ChatGPT Codex", t("اشتراک ChatGPT با برنامهٔ رسمی Codex"), "sub"],
  "oauth-zcode-zai": ["Z.ai GLM", t("ورود با حساب Z.ai؛ کلید خودکار ساخته می‌شود"), "sub"],
  "free-aistudio": ["Google AI Studio", t("کلید رایگان Gemini از گوگل"), "free"],
  "oauth-antigravity-agy": ["Google Antigravity", t("اشتراک Google AI Pro یا Ultra"), "sub"],
  "oauth-google-ultra": ["Google AI Ultra", t("Gemini 4 از سهمیهٔ پلن Ultra"), "sub"],
  "oauth-zcode-bigmodel": ["BigModel CN (GLM)", t("حساب BigModel چین؛ کلید خودکار"), "sub"],
  "oauth-stepcode-oversea": ["StepCode Global", t("اشتراک جهانی StepFun، ورود با حساب"), "sub"],
  "oauth-stepcode-cn": ["StepCode CN", t("اشتراک StepFun چین، ورود با حساب"), "sub"],
  "oauth-qoder": ["Qoder", t("ورود با حساب Qoder در مرورگر"), "sub"],
  "oauth-openrouter": ["OpenRouter", t("ورود به OpenRouter؛ کلید خودکار ساخته می‌شود"), "key"],
  "key-claude": ["Anthropic API", t("کلید رسمی Claude، پرداخت به‌ازای مصرف"), "key"],
  "key-openai": ["OpenAI API", t("کلید رسمی GPT، پرداخت به‌ازای مصرف"), "key"],
  "key-zai-claude": [t("Z.ai GLM با کلید"), t("کلید Coding Plan روی Claude Code"), "key"],
  "key-zai-openai": [t("Z.ai GLM (سازگار با OpenAI)"), t("کلید Coding Plan، اتصال سبک"), "key"],
  "key-bigmodel-claude": [t("BigModel CN با کلید"), t("کلید GLM چین روی Claude Code"), "key"],
  "key-stepcode-claude": [t("StepCode با کلید"), t("کلید StepFun، جهانی یا چین"), "key"],
  "key-openrouter": [t("OpenRouter با کلید"), t("صدها مدل با یک کلید"), "key"],
  "key-synthetic": ["Synthetic.new", t("مدل‌های باز روی Claude Code"), "key"],
  "key-opencode-go": ["OpenCode Go", t("اشتراک مدل‌های باز کدنویسی"), "key"],
  "key-qoder-pat": [t("Qoder با توکن"), t("توکن دسترسی شخصی Qoder"), "key"],
  "key-cursor": ["Cursor", t("کلید حساب Cursor"), "key"],
  "free-ollama": ["Ollama", t("مدل‌های محلی روی همین سرور"), "local"],
  "free-opencode-cli": ["OpenCode CLI", t("بدون کلید و ثبت‌نام"), "free"],
  "free-kilo": ["Kilo Gateway", t("درگاه رایگان بدون کلید"), "free"],
  "free-groq": ["Groq", t("مدل‌های باز سریع، کلید رایگان"), "free"],
  "free-nvidia": ["NVIDIA NIM", t("مدل‌های NVIDIA، کلید رایگان"), "free"],
  "free-openrouter": ["OpenRouter Free", t("فقط مدل‌های رایگان OpenRouter"), "free"],
  "free-mistral": ["Mistral Free", t("Codestral و Devstral، کلید رایگان"), "free"],
  "free-github-models": ["GitHub Models", t("رایگان با توکن گیت‌هاب"), "free"],
  "oauth-copilot": ["GitHub Copilot", t("اشتراک Copilot، ورود غیررسمی"), "sub"],
  "oauth-kimi": ["Kimi Coding", t("اشتراک Kimi، ورود با کد دستگاه"), "sub"],
  "oauth-kimi-ai": ["Kimi Coding Global", t("نسخهٔ جهانی Kimi"), "sub"],
  "oauth-codex-direct": [t("ChatGPT Codex (مستقیم)"), t("بدون برنامهٔ رسمی Codex"), "sub"],
  "oauth-antigravity-direct": [t("Antigravity (مستقیم)"), t("بدون برنامهٔ agy؛ ریسک بالا"), "sub"],
  "oauth-gemini-cli": [t("Gemini CLI (مستقیم)"), t("سهمیهٔ Gemini CLI، بدون برنامهٔ رسمی"), "sub"],
  "oauth-xai": ["xAI Grok", t("اشتراک Grok، ورود با کد دستگاه"), "sub"],
  "oauth-meta": ["Meta Muse", t("مدل‌های Muse و Llama"), "sub"],
  "oauth-trae": ["Trae", t("اشتراک IDE Trae، نسخهٔ جهانی"), "sub"],
  "oauth-trae-cn": ["Trae CN", t("اشتراک IDE Trae، نسخهٔ چین"), "sub"],
  "oauth-doubaowork": ["Doubao Work", t("ورود با اسکن کد QR"), "sub"],
  "oauth-workbuddy": ["Tencent WorkBuddy", t("اشتراک Tencent Copilot چین"), "sub"],
  "oauth-workbuddy-ai": ["CodeBuddy Global", t("نسخهٔ جهانی CodeBuddy"), "sub"],
  "oauth-mimo": ["Xiaomi MiMo", t("حساب شیائومی، اجرای ایزوله"), "sub"],
  "key-custom-claude": [t("آدرس دلخواه سازگار با Anthropic"), t("Claude Code روی سرویس خودت"), "key"],
  "key-custom-openai": [t("آدرس دلخواه سازگار با OpenAI"), t("vLLM، LiteLLM یا گیت‌وی خودت"), "key"],
  "key-codex-custom": [t("Codex CLI با آدرس دلخواه"), t("برنامهٔ Codex روی سرویس خودت"), "key"],
  "free-gemini-web": [t("Gemini Web (کوکی)"), t("کوکی مرورگر؛ آزمایشی"), "free"],
  "free-gemini-web2api": ["Gemini Web 2", t("بدون کوکی؛ آزمایشی"), "free"],
  "free-gemini-web3": ["Gemini Web 3", t("Chromium روی سرور؛ آزمایشی"), "free"],
};
const ALL_ITEMS = [...OAUTH_SAFE_ITEMS, ...OAUTH_DIRECT_ITEMS, ...API_KEY_ITEMS, ...FREE_ITEMS].map((it) => {
  const [name, line, tag] = ROWS[it.id] || [it.title, it.subtitle, "key"];
  return { ...it, name, line, tag };
});
const itemsOf = (ids) => ids.map((id) => ALL_ITEMS.find((it) => it.id === id)).filter(Boolean);
const GROUPS = [
  { id: "recommended", label: t("پیشنهادی"), items: itemsOf(["oauth-claude", "oauth-codex-cli", "oauth-zcode-zai", "free-aistudio"]) },
  { id: "subscriptions", label: t("اشتراک‌ها"), items: itemsOf(["oauth-antigravity-agy", "oauth-google-ultra", "oauth-zcode-bigmodel", "oauth-stepcode-oversea", "oauth-stepcode-cn", "oauth-qoder"]) },
  { id: "keys", label: t("کلیدهای API"), items: itemsOf(["key-claude", "key-openai", "key-zai-claude", "key-zai-openai", "key-bigmodel-claude", "key-stepcode-claude", "oauth-openrouter", "key-openrouter", "key-synthetic", "key-opencode-go", "key-qoder-pat", "key-cursor"]) },
  { id: "free", label: t("رایگان و محلی"), items: itemsOf(["free-ollama", "free-opencode-cli", "free-kilo", "free-groq", "free-nvidia", "free-openrouter", "free-mistral", "free-github-models"]) },
];
// Advanced, folded by default: unofficial sign-ins, your own endpoint, the Gemini Web experiments, the ACP
// registry — and any catalog item a group above forgot, so nothing silently drops out of the drawer.
const listed = new Set(GROUPS.flatMap((g) => g.items.map((it) => it.id)));
const ADVANCED_FIRST = ["key-custom-claude", "key-custom-openai", "key-codex-custom", "free-gemini-web", "free-gemini-web2api", "free-gemini-web3"];
GROUPS.push({ id: "advanced", label: t("پیشرفته"), items: [...itemsOf(ADVANCED_FIRST), ...ALL_ITEMS.filter((it) => !listed.has(it.id) && !ADVANCED_FIRST.includes(it.id))] });

const ACP_COMMON_ENV_KEYS = [
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "OPENROUTER_API_KEY",
  "XAI_API_KEY",
];

// Where each catalog item talks to, for the ones the setup egress probe checks (egress-probe.mjs ENGINE_HOSTS).
const HOST_OF = {
  "oauth-claude": "api.anthropic.com", "key-claude": "api.anthropic.com",
  "oauth-codex-cli": "api.openai.com", "oauth-codex-direct": "api.openai.com", "key-openai": "api.openai.com",
  "key-cursor": "api2.cursor.sh",
  "oauth-openrouter": "openrouter.ai", "key-openrouter": "openrouter.ai", "free-openrouter": "openrouter.ai",
  "oauth-zcode-zai": "api.z.ai", "key-zai-claude": "api.z.ai", "key-zai-openai": "api.z.ai",
};
let egressAsk = null; // one probe per page: it takes a few seconds and the answer rarely changes

// Shown only when the probe says this server cannot reach the picked engine (directly nor through the
// proxy in use): one line and a way to set a proxy right here, instead of a proxy step for everyone.
function ReachHint({ host }) {
  const [row, setRow] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let alive = true;
    egressAsk ||= api("/api/setup/egress").catch(() => null);
    egressAsk.then((probe) => {
      if (!alive || !probe) return;
      const direct = probe.direct?.find((r) => r.host === host);
      const via = probe.viaProxy?.find((r) => r.host === host);
      setRow(direct && direct.result !== "ok" && via?.result !== "ok" ? direct : null);
    });
    return () => { alive = false; };
  }, [host]);
  if (!row) return null;
  return (
    <div className="space-y-3 rounded-2xl border border-warn/35 bg-warn/10 p-3.5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <ShieldAlert className="size-4 shrink-0 text-warn" />
        <span className="min-w-0 flex-1">{t("این سرور به {host} نمی‌رسد؛ اول یک پراکسی بگذارید.", { host: row.label || host })}</span>
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="press rounded-lg border bg-background px-3 py-1.5 text-xs font-medium">{t("تنظیم پراکسی")}</button>
      </div>
      {open ? <ProxyStep heading={false} onSaved={() => { egressAsk = null; setOpen(false); setRow(null); }} /> : null}
    </div>
  );
}

/** The engine list and the connect step of the picked one: the Add-engine drawer and the first-run setup
 *  both draw this one component. `heading` off = no title row on the list (the page has its own). */
export function EnginePicker({ data, onAdded, onClose = null, heading = true, Title = "h2" }) {
  const [browseAcp, setBrowseAcp] = useState(false); // the ACP registry list, opened from «پیشرفته»
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState(null); // catalog item or { flowType: "acp", acp: agent }

  // ACP registry state
  const [acpList, setAcpList] = useState([]);
  const [acpLoading, setAcpLoading] = useState(false);
  const [acpError, setAcpError] = useState("");
  const acpLoadedRef = useRef(false);

  // Configuration form state for selected item
  const [label, setLabel] = useState("");
  const [proxyUrl, setProxyUrl] = useState("");
  const [timezone, setTimezone] = useState("");
  const [securityProfile, setSecurityProfile] = useState("trusted");
  // Only the install's owner (no role) lifts a free engine to trusted; an admin keeps the default (users.mjs refuses it too).
  const owner = !useAuthMe()?.role;
  const [harnessMode, setHarnessMode] = useState("claude"); // "claude" | "openai" for ZCode/StepCode/OpenRouter
  const [stepRegion, setStepRegion] = useState("stepcode-oversea");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [smallModel, setSmallModel] = useState("");
  const [contextWindow, setContextWindow] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [multiKey, setMultiKey] = useState(false);
  const [acpEnvRows, setAcpEnvRows] = useState([]);
  const [probedModels, setProbedModels] = useState([]);
  const [probing, setProbing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [probeResult, setProbeResult] = useState(null);
  const [createdId, setCreatedId] = useState(null);

  const loadAcp = useCallback(async (force = false) => {
    setAcpLoading(true);
    setAcpError("");
    try {
      const r = await api(`/api/acp-registry${force ? "?refresh=1" : ""}`);
      setAcpList(Array.isArray(r?.agents) ? r.agents : []);
      acpLoadedRef.current = true;
    } catch (e) {
      setAcpError(e.message || t("رجیستری ACP بارگذاری نشد"));
    }
    setAcpLoading(false);
  }, []);

  useEffect(() => {
    if (!acpLoadedRef.current) loadAcp(false);
  }, [loadAcp]);

  const selectItem = (item) => {
    if (item?.flowType === "browse-acp") return setBrowseAcp(true);
    setSelected(item);
    setLabel("");
    setProxyUrl("");
    setTimezone("");
    setSecurityProfile(item?.forcedIsolated ? "isolated" : "trusted");
    setHarnessMode(item?.defaultHarness || "claude");
    setStepRegion("stepcode-oversea");
    const presetObj = item?.preset ? (data?.presets || []).find((p) => p.id === item.preset) : null;
    setBaseUrl(item?.defaultBaseUrl || presetObj?.baseUrl || "");
    setModel(item?.defaultModel || presetObj?.defaultModel || "");
    setSmallModel("");
    setContextWindow("");
    setApiKey("");
    setMultiKey(Boolean(item?.multiKeyDefault || presetObj?.multiKey));
    setAcpEnvRows([]);
    setProbedModels(Array.isArray(presetObj?.models) ? presetObj.models.map((m) => (typeof m === "string" ? { id: m, name: m } : m)) : []);
    setProbeResult(null);
    setCreatedId(null);
  };

  const resetAndClose = () => {
    if (saving) return;
    setSelected(null);
    setSearch("");
    setBrowseAcp(false);
    onClose?.();
  };

  const buildCreateBody = () => {
    if (!selected) return null;
    const common = {
      ...(label.trim() ? { label: label.trim() } : {}),
      ...(proxyUrl.trim() ? { proxyUrl: proxyUrl.trim() } : {}),
      ...(timezone.trim() ? { timezone: timezone.trim() } : {}),
      // Free/anonymous presets start isolated; the owner may still pick trusted (sent only then).
      ...(securityProfile === "isolated" ? { securityProfile: "isolated" } : selected.forcedIsolated ? { securityProfile: "trusted" } : {}),
    };
    if (selected.flowType === "acp") {
      const acpEnv = {};
      for (const row of acpEnvRows) {
        const k = String(row.key || "").trim().toUpperCase();
        const v = String(row.value || "").trim();
        if (k && v) acpEnv[k] = v;
      }
      return {
        kind: "openai",
        acpAgent: selected.acp.id,
        ...(Object.keys(acpEnv).length ? { acpEnv } : {}),
        ...common,
      };
    }
    if (selected.flowType === "claude") {
      return { kind: "claude", ...common };
    }
    if (selected.flowType === "plan") {
      return {
        kind: "openai",
        plan: selected.plan,
        ...(selected.transport ? { transport: selected.transport } : {}),
        ...common,
      };
    }
    if (selected.flowType === "mint") {
      if (selected.kind === "qoder") {
        return { kind: "qoder", ...common };
      }
      if (selected.supportsHarnessToggle && harnessMode === "claude") {
        return { kind: "claude", endpoint: selected.claudeEndpoint, ...common };
      }
      return { kind: "openai", preset: selected.openaiPreset, ...common };
    }
    // API key or Free engine
    const finalKey = apiKey.trim() || (selected.defaultKeyIfEmpty || "");
    if (selected.allowStepRegionToggle) {
      return {
        kind: "claude",
        endpoint: stepRegion,
        ...(finalKey ? { apiKey: finalKey } : {}),
        ...common,
      };
    }
    if (selected.customClaude) {
      return {
        kind: "claude",
        endpoint: "custom",
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        ...(smallModel.trim() ? { smallModel: smallModel.trim() } : {}),
        ...(Number(contextWindow) > 0 ? { contextWindow: Number(contextWindow) } : {}),
        ...(finalKey ? { apiKey: finalKey } : {}),
        ...common,
      };
    }
    return {
      kind: selected.kind,
      ...(selected.endpoint ? { endpoint: selected.endpoint } : {}),
      ...(selected.preset ? { preset: selected.preset } : {}),
      ...(selected.codexCli ? { codexCli: true } : {}),
      ...((selected.customUrl || selected.preset === "ollama") && baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
      ...(model.trim() ? { model: model.trim() } : {}),
      ...(finalKey ? { apiKey: finalKey } : {}),
      ...common,
    };
  };

  // Lazy account creator passed into ClaudeSignin / PlanSignin / OAuthMintSignin:
  // creates the account right when Sign In is clicked (with proxyUrl & timezone already saved!),
  // or updates proxyUrl/timezone/label if the user tweaked them before retrying.
  const ensureOAuthAccount = async () => {
    const body = buildCreateBody();
    if (createdId) {
      await api(`/api/providers/${createdId}`, {
        method: "PATCH",
        body: {
          ...(label.trim() ? { label: label.trim() } : {}),
          proxyUrl: proxyUrl.trim(),
          timezone: timezone.trim(),
          ...(body?.acpEnv ? { acpEnv: body.acpEnv, acpEnvReplace: true } : {}),
        },
      });
      return createdId;
    }
    const r = await api("/api/providers", { method: "POST", body });
    setCreatedId(r.id);
    await onAdded?.(null);
    return r.id;
  };

  const probeDraftModels = async () => {
    setProbing(true);
    try {
      const r = await api("/api/providers/probe-models", {
        method: "POST",
        body: {
          baseUrl: baseUrl.trim(),
          preset: selected?.preset || "",
          apiKey: apiKey.trim(),
          proxyUrl: proxyUrl.trim(),
        },
      });
      if (!r?.ok) {
        toast.error(r?.error || t("خواندن مدل‌ها ناموفق بود"));
      } else if (!r.models?.length) {
        toast.message(t("مدلی از این آدرس برنگشت؛ نام مدل را دستی بنویسید."));
      } else {
        setProbedModels(r.models);
        if (!model && r.models[0]?.id) setModel(r.models[0].id);
        toast.success(t("{n} مدل از سرویس خوانده شد", { n: r.models.length.toLocaleString(locale) }));
      }
    } catch (e) {
      toast.error(e.message);
    }
    setProbing(false);
  };

  const saveDirectEngine = async () => {
    if (!selected) return;
    if (!selected.keyOptional && selected.flowType !== "acp" && !apiKey.trim()) {
      toast.error(t("ابتدا کلید یا توکن دسترسی را وارد کنید."));
      return;
    }
    if ((selected.customUrl || selected.customClaude) && !baseUrl.trim()) {
      toast.error(t("آدرس سرویس (Base URL) را وارد کنید."));
      return;
    }
    if (selected.customClaude && !model.trim()) {
      toast.error(t("نام مدل اصلی را وارد کنید."));
      return;
    }
    setSaving(true);
    setProbeResult(null);
    try {
      let targetId = createdId;
      const body = buildCreateBody();
      if (!targetId) {
        const created = await api("/api/providers", { method: "POST", body });
        targetId = created.id;
        setCreatedId(targetId);
      } else {
        await api(`/api/providers/${targetId}`, { method: "PATCH", body });
      }
      if (selected.flowType === "acp") {
        await onAdded?.(targetId);
        resetAndClose();
        setSaving(false);
        return;
      }
      const check = await api(`/api/doctor/engine/${targetId}?fresh=1`).catch((e) => ({ ok: false, detail: e.message }));
      setProbeResult(check);
      await onAdded?.(check?.ok ? targetId : null);
      if (check?.ok) {
        resetAndClose();
      } else {
        toast.error(t("موتور ساخته شد اما تست اتصال خطا داد؛ جزئیات را بررسی و اصلاح کنید."));
      }
    } catch (e) {
      toast.error(e.message);
    }
    setSaving(false);
  };

  const query = search.trim().toLowerCase();
  const matchItem = (it) =>
    !query ||
    [it.name, it.line, it.title, it.subtitle, it.badge, it.plan, it.preset, it.endpoint, it.mintMethod, it.id]
      .filter(Boolean)
      .some((s) => String(s).toLowerCase().includes(query));

  const filteredAcp = useMemo(() => {
    const sorted = [...acpList].sort((a, b) => Number(b.usable) - Number(a.usable) || String(a.name).localeCompare(String(b.name)));
    if (!query) return sorted;
    return sorted.filter((a) =>
      [a.id, a.name, a.description, a.license, a.website].filter(Boolean).some((s) => String(s).toLowerCase().includes(query)),
    );
  }, [acpList, query]);

  const hasAcpEnvFilled = acpEnvRows.some((r) => String(r.key || "").trim() && String(r.value || "").trim());
  const field = "w-full rounded-xl border bg-background px-3 py-2 text-sm";
  const labelCls = "mb-1 block text-xs font-medium text-muted-foreground";

  // One row: logo, name, a short line, a tag. Unofficial sign-ins carry a small warning mark; what
  // the warning says is on the next step.
  const renderCatalogRow = (item) => {
    const tag = TAGS[item.tag];
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => selectItem(item)}
        className="press group flex min-h-14 w-full items-center gap-3 px-3.5 py-2.5 text-start transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-none"
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-muted/40">
          {item.flowType === "browse-acp" ? <Boxes className="size-4 text-muted-foreground" /> : <EngineLogo id={item.logo} className="size-4" bare />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-foreground group-hover:text-primary">{item.name}</span>
          <span className="line-clamp-2 block text-xs text-muted-foreground">{item.line}</span>
        </span>
        {item.riskNote || item.group === "direct" ? (
          <span role="img" title={t("نیازمند احتیاط")} aria-label={t("نیازمند احتیاط")} className="shrink-0 text-warn">
            <ShieldAlert className="size-3.5" />
          </span>
        ) : null}
        {tag ? <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${tag.cls}`}>{tag.label}</span> : null}
        <ChevronRight className="size-4 shrink-0 text-muted-foreground/60 rtl:rotate-180" aria-hidden="true" />
      </button>
    );
  };
  const renderGroup = (label, rows, extra = null) => (
    <section key={label} className="space-y-1.5">
      <h3 className="px-1 text-[11px] font-semibold text-muted-foreground">{label}</h3>
      <div className="divide-y divide-border/60 overflow-hidden rounded-2xl border bg-card">
        {rows.map(renderCatalogRow)}
        {extra}
      </div>
    </section>
  );
  const acpRow = {
    id: "acp-registry",
    flowType: "browse-acp",
    name: t("رجیستری ACP"),
    line: acpList.length ? t("{n} ایجنت آماده، نصب خودکار", { n: acpList.length.toLocaleString(locale) }) : t("ایجنت‌های رجیستری رسمی ACP"),
  };

  const renderAcpCard = (agent) => (
    <div
      key={agent.id}
      className={`flex flex-col justify-between gap-3 rounded-2xl border bg-card p-3.5 transition-colors ${agent.usable ? "hover:border-primary/40" : "opacity-65"}`}
    >
      <div className="flex items-start gap-3">
        <EngineLogo id={ACP_LOGO[agent.id]} iconSrc={agent.icon} className="size-10 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-semibold text-foreground" dir="auto">{agent.name}</span>
            {agent.version ? (
              <span dir="ltr" className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                v{agent.version}
              </span>
            ) : null}
            {agent.distKind ? (
              <span dir="ltr" className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 font-mono text-[10px] font-medium text-primary">
                {agent.distKind === "npx" ? <Package className="size-2.5" /> : <Terminal className="size-2.5" />}
                {agent.distKind}
              </span>
            ) : (
              <span className="rounded-full bg-warn/12 px-2 py-0.5 text-[10px] text-warn">
                {t("فاقد بستهٔ تاییدشده روی این سرور")}
              </span>
            )}
          </div>
          {agent.description ? (
            <p className="mt-1 line-clamp-2 text-xs leading-5 text-muted-foreground" dir="auto">{agent.description}</p>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2.5 text-[11px]">
        <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
          {agent.license ? <span dir="ltr">{agent.license}</span> : null}
          {agent.website ? (
            <a href={agent.website} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 hover:text-foreground hover:underline">
              {t("سایت")} <ExternalLink className="size-2.5" />
            </a>
          ) : null}
          {agent.repository ? (
            <a href={agent.repository} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 hover:text-foreground hover:underline">
              {t("مخزن")} <ExternalLink className="size-2.5" />
            </a>
          ) : null}
        </div>
        <button
          type="button"
          disabled={!agent.usable}
          onClick={() =>
            selectItem({
              id: `acp-${agent.id}`,
              flowType: "acp",
              acp: agent,
              title: agent.name,
              subtitle: agent.description || `ACP Registry · ${agent.id}`,
              logo: ACP_LOGO[agent.id],
              iconSrc: agent.icon,
            })
          }
          className="press inline-flex items-center gap-1 rounded-xl bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Plus className="size-3.5" /> {t("انتخاب و اتصال")}
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {heading || selected || browseAcp ? (
        <div className="flex items-center justify-between gap-3 border-b bg-card/80 px-5 py-4 backdrop-blur-md">
          <div className="flex min-w-0 items-center gap-2.5">
            {selected || browseAcp ? (
              <button
                type="button"
                onClick={() => (selected ? setSelected(null) : setBrowseAcp(false))}
                disabled={saving}
                className="press inline-flex items-center gap-1 rounded-xl border bg-background px-2.5 py-1.5 text-xs font-medium hover:bg-muted"
              >
                <ArrowRight className="size-3.5 ltr:rotate-180" /> {t("بازگشت")}
              </button>
            ) : null}
            <div className="min-w-0">
              <Title className="truncate text-base font-semibold">
                {browseAcp && !selected ? t("رجیستری ACP") : t("افزودن موتور")}
              </Title>
              <p className="truncate text-xs text-muted-foreground">
                {selected
                  ? selected.title
                  : browseAcp
                    ? t("ایجنت‌های رجیستری رسمی ACP")
                    : t("یکی را انتخاب کن؛ جزئیات در قدم بعد می‌آید.")}
              </p>
            </div>
          </div>
          {onClose ? (
            <button
              type="button"
              onClick={resetAndClose}
              className="press rounded-xl border p-2 text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label={t("بستن")}
            >
              <X className="size-4" />
            </button>
          ) : null}
        </div>
      ) : null}

            {!selected ? (
              <>
                {/* Search */}
                <div className="border-b bg-card/40 px-5 py-3">
                  <div className="relative">
                    <Search className="pointer-events-none absolute start-3 top-2.5 size-4 text-muted-foreground" />
                    <input
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder={t("جستجوی موتور یا سرویس…")}
                      className="w-full rounded-xl border bg-background py-2 ps-9 pe-8 text-xs focus:border-primary focus:outline-none"
                    />
                    {search ? (
                      <button
                        type="button"
                        onClick={() => setSearch("")}
                        className="absolute end-2.5 top-2 rounded p-0.5 text-muted-foreground hover:text-foreground"
                      >
                        <X className="size-3.5" />
                      </button>
                    ) : null}
                  </div>
                </div>

                {/* Catalog: short rows in groups; «پیشرفته» folds; the ACP registry is its own list (its own scroll) */}
                <div key={browseAcp ? "acp" : "list"} className="flex-1 space-y-5 overflow-y-auto p-5">
                  {query ? (
                    <div className="space-y-4">
                      {ALL_ITEMS.some(matchItem) ? renderGroup(t("پروایدرها و سرویس‌ها"), ALL_ITEMS.filter(matchItem)) : null}
                      {filteredAcp.length > 0 ? (
                        <div className="space-y-2.5">
                          <h3 className="px-1 text-[11px] font-semibold text-muted-foreground">{t("ایجنت‌های رجیستری رسمی ACP")}</h3>
                          <div className="grid gap-2.5 sm:grid-cols-2">{filteredAcp.map(renderAcpCard)}</div>
                        </div>
                      ) : null}
                      {!ALL_ITEMS.some(matchItem) && filteredAcp.length === 0 ? (
                        <p className="py-12 text-center text-xs text-muted-foreground">{t("موتوری با این عبارت پیدا نشد.")}</p>
                      ) : null}
                    </div>
                  ) : browseAcp ? (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border bg-card p-3 text-xs">
                        <div className="space-y-0.5">
                          <p className="font-semibold text-foreground">{t("رجیستری رسمی Agent Client Protocol (ACP)")}</p>
                          <p className="text-[11px] text-muted-foreground">
                            {t("هر ایجنت به‌صورت خودکار دانلود، صحت‌سنجی (SHA-256 / npx) و در پوشهٔ مجزای خودش اجرا می‌شود.")}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => loadAcp(true)}
                          disabled={acpLoading}
                          className="press inline-flex items-center gap-1.5 rounded-xl border bg-background px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50"
                        >
                          <RefreshCw className={`size-3.5 ${acpLoading ? "animate-spin" : ""}`} />
                          {t("تازه‌سازی فهرست")}
                        </button>
                      </div>

                      {acpLoading && !acpList.length ? (
                        <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
                          <Loader2 className="size-4 animate-spin" /> {t("در حال دریافت فهرست رسمی ایجنت‌های ACP…")}
                        </div>
                      ) : acpError && !acpList.length ? (
                        <div className="rounded-2xl border border-bad/25 bg-bad/8 p-4 text-center text-xs text-bad">
                          <p>{acpError}</p>
                          <button type="button" onClick={() => loadAcp(true)} className="mt-2 rounded-lg border bg-background px-3 py-1 text-foreground">
                            {t("تلاش دوباره")}
                          </button>
                        </div>
                      ) : (
                        <div className="grid gap-2.5 sm:grid-cols-2">{filteredAcp.map(renderAcpCard)}</div>
                      )}
                    </div>
                  ) : (
                    <>
                      {GROUPS.filter((g) => g.id !== "advanced").map((g) => renderGroup(g.label, g.items))}
                      <section className="space-y-1.5">
                        <button
                          type="button"
                          onClick={() => setShowAdvanced((v) => !v)}
                          aria-expanded={showAdvanced}
                          className="press inline-flex items-center gap-1.5 px-1 text-[11px] font-semibold text-muted-foreground hover:text-foreground"
                        >
                          <ChevronDown className={`size-3.5 transition-transform ${showAdvanced ? "" : "-rotate-90 rtl:rotate-90"}`} />
                          {t("پیشرفته ({n})", { n: (GROUPS.at(-1).items.length + 1).toLocaleString(locale) })}
                        </button>
                        {showAdvanced ? (
                          <div className="divide-y divide-border/60 overflow-hidden rounded-2xl border bg-card">
                            {GROUPS.at(-1).items.map(renderCatalogRow)}
                            {renderCatalogRow(acpRow)}
                          </div>
                        ) : null}
                      </section>
                    </>
                  )}
                </div>
              </>
            ) : (
              /* Selected Item Configuration & Connection View */
              <div className="flex-1 space-y-4 overflow-y-auto p-5">
                {/* Summary Banner */}
                <div className="flex items-start gap-3 rounded-2xl border bg-card p-3.5">
                  <EngineLogo id={selected.logo} iconSrc={selected.iconSrc} className="size-10 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold">{selected.title}</h3>
                      {createdId ? (
                        <span dir="ltr" className="rounded-md bg-ok/12 px-2 py-0.5 font-mono text-[10px] font-medium text-ok">
                          {createdId}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{selected.subtitle}</p>
                  </div>
                </div>

                {HOST_OF[selected.id] ? <ReachHint host={HOST_OF[selected.id]} /> : null}

                {/* Explicit Risk Warning Banner for Unofficial / Direct OAuth */}
                {selected.riskNote ? (
                  <div className="rounded-2xl border border-warn/35 bg-warn/10 p-3.5 text-xs leading-6">
                    <div className="flex items-center gap-2 font-semibold text-warn">
                      <ShieldAlert className="size-4 shrink-0" />
                      <span>{t("هشدار ریسک حساب کاربری")}</span>
                    </div>
                    <p className="mt-1 text-foreground/90">{selected.riskNote}</p>
                    {selected.group === "direct" ? (
                      <p className="mt-1 text-foreground/75">
                        {t("این روش پروتکل داخلی سرویس را مستقیم اجرا می‌کند و برخی فروشندگان آن را خلاف شرایط استفاده می‌دانند؛ پیش از ورود یک «پروکسی اختصاصی ثابت» تنظیم کن.")}
                      </p>
                    ) : null}
                  </div>
                ) : null}

                {/* Harness toggle for ZCode / StepCode / OpenRouter OAuth */}
                {selected.supportsHarnessToggle && !createdId ? (
                  <div className="rounded-2xl border bg-card p-3.5">
                    <span className={labelCls}>{t("موتور اجرای این حساب")}</span>
                    <div className="mt-1.5 grid gap-2 sm:grid-cols-2">
                      <button
                        type="button"
                        onClick={() => setHarnessMode("claude")}
                        className={`rounded-xl border p-2.5 text-right text-xs transition-colors ${harnessMode === "claude" ? "border-primary bg-primary/8 text-foreground" : "bg-background text-muted-foreground hover:bg-muted/50"}`}
                      >
                        <div className="font-semibold">{t("موتور کامل Claude Code (پیشنهادی)")}</div>
                        <div className="mt-0.5 text-[11px] opacity-80">{t("با تمام ابزارها، شل، مهارت‌ها و فشرده‌سازی خودکار کانتکست")}</div>
                      </button>
                      <button
                        type="button"
                        onClick={() => setHarnessMode("openai")}
                        className={`rounded-xl border p-2.5 text-right text-xs transition-colors ${harnessMode === "openai" ? "border-primary bg-primary/8 text-foreground" : "bg-background text-muted-foreground hover:bg-muted/50"}`}
                      >
                        <div className="font-semibold">{t("موتور سبک OpenAI-Compatible")}</div>
                        <div className="mt-0.5 text-[11px] opacity-80">{t("اتصال مستقیم REST با امکان انتخاب حالت ایزوله")}</div>
                      </button>
                    </div>
                  </div>
                ) : null}

                {selected.allowStepRegionToggle && !createdId ? (
                  <div className="rounded-2xl border bg-card p-3.5">
                    <span className={labelCls}>{t("منطقهٔ حساب StepCode")}</span>
                    <div className="mt-1.5 grid grid-cols-2 gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => setStepRegion("stepcode-oversea")}
                        className={`rounded-xl border p-2 font-medium ${stepRegion === "stepcode-oversea" ? "border-primary bg-primary/8 text-primary" : "bg-background text-muted-foreground"}`}
                      >
                        Global (api.stepfun.ai)
                      </button>
                      <button
                        type="button"
                        onClick={() => setStepRegion("stepcode")}
                        className={`rounded-xl border p-2 font-medium ${stepRegion === "stepcode" ? "border-primary bg-primary/8 text-primary" : "bg-background text-muted-foreground"}`}
                      >
                        China (api.stepfun.com)
                      </button>
                    </div>
                  </div>
                ) : null}

                {/* Core Account Metadata + Pre-Auth Proxy & Security Profile */}
                <div className="space-y-3 rounded-2xl border bg-card p-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block">
                      <span className={labelCls}>{t("نام نمایشی (اختیاری)")}</span>
                      <input
                        className={field}
                        value={label}
                        onChange={(e) => setLabel(e.target.value)}
                        placeholder={t("مثلاً حساب شخصی")}
                      />
                    </label>

                    {(selected.kind === "openai" || selected.flowType === "acp" || (selected.supportsHarnessToggle && harnessMode === "openai") || selected.forcedIsolated) && (owner || !selected.forcedIsolated) ? (
                      <label className="block">
                        <span className={labelCls}>{t("سطح دسترسی پیش‌فرض")}</span>
                        <select className={field} value={securityProfile} onChange={(e) => setSecurityProfile(e.target.value)}>
                          <option value="trusted">{t("معتمد — دسترسی کامل به ترمینال و ابزارها")}</option>
                          <option value="isolated">{t("ایزوله — بدون شل و با سانسور اسرار")}</option>
                        </select>
                        {selected.forcedIsolated && securityProfile === "trusted" ? (
                          <span className="mt-1.5 block text-xs leading-5 text-muted-foreground">{t("این سرویس رایگان ممکن است درخواست‌ها را ذخیره کند؛ با معتمد، ترمینال، فایل‌های سرور و اسرار هم به آن می‌رسد.")}</span>
                        ) : null}
                      </label>
                    ) : selected.forcedIsolated ? (
                      <div className="flex items-end">
                        <div className="flex w-full items-center gap-2 rounded-xl border border-amber-500/25 bg-amber-500/8 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
                          <Shield className="size-4 shrink-0" />
                          <span>{t("اجرا در پروفایل امنیتی ایزوله")}</span>
                        </div>
                      </div>
                    ) : null}
                  </div>

                  {/* Pre-Auth Proxy & Timezone — open automatically when riskNote is present! */}
                  <details open={Boolean(selected.riskNote)} className="rounded-xl border bg-background px-3 py-2.5">
                    <summary className="cursor-pointer text-xs font-medium text-foreground/90">
                      {t("پروکسی اختصاصی و منطقهٔ زمانی (پیش از اولین اتصال / ورود)")}
                    </summary>
                    <div className="mt-2.5 grid gap-3 sm:grid-cols-2">
                      <label className="block">
                        <span className={labelCls}>{t("آدرس پروکسی (HTTP / SOCKS5)")}</span>
                        <input
                          className={field}
                          dir="ltr"
                          value={proxyUrl}
                          onChange={(e) => setProxyUrl(e.target.value)}
                          placeholder="socks5://user:pass@127.0.0.1:1080"
                        />
                      </label>
                      <label className="block">
                        <span className={labelCls}>{t("منطقهٔ زمانی (Timezone)")}</span>
                        <input
                          className={field}
                          dir="ltr"
                          value={timezone}
                          onChange={(e) => setTimezone(e.target.value)}
                          placeholder="America/Toronto"
                        />
                      </label>
                    </div>
                    <p className="mt-1.5 text-[11px] text-muted-foreground">
                      {t("با پر کردن این بخش پیش از زدن «ورود»، حتی درخواست اول OAuth و دریافت توکن هم از همین آی‌پی عبور می‌کند و آی‌پی سرور لو نمی‌رود.")}
                    </p>
                  </details>
                </div>

                {/* API Key / Custom Endpoint Fields (when not an OAuth flow) */}
                {!selected.flowType ? (
                  <div className="space-y-3 rounded-2xl border bg-card p-4">
                    {(selected.customUrl || selected.customClaude || selected.preset === "ollama") ? (
                      <label className="block">
                        <span className={labelCls}>{t("آدرس سرویس (Base URL)")}</span>
                        <input
                          className={field}
                          dir="ltr"
                          value={baseUrl}
                          onChange={(e) => setBaseUrl(e.target.value)}
                          placeholder={selected.customClaude ? "https://api.example.com/anthropic" : "https://api.example.com/v1"}
                        />
                      </label>
                    ) : null}

                    {!selected.keyOptional || selected.preset === "ollama" ? (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className={labelCls}>
                            {selected.preset === "gemini-web" || selected.preset === "gemini-web3"
                              ? t("مقدار هدر Cookie از تب gemini.google.com")
                              : multiKey
                                ? t("کلیدهای API (هر خط یک کلید برای چرخش خودکار)")
                                : t("کلید دسترسی (API Key)")}
                          </span>
                          <div className="flex items-center gap-3">
                            {selected.helpUrl ? (
                              <a href={selected.helpUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline">
                                {t(selected.helpLabel || t("دریافت کلید"))} <ExternalLink className="size-3" />
                              </a>
                            ) : null}
                            {selected.kind === "openai" && selected.preset !== "gemini-web" && selected.preset !== "gemini-web3" && !selected.codexCli ? (
                              <button type="button" onClick={() => setMultiKey((v) => !v)} className="text-[11px] text-primary hover:underline">
                                {multiKey ? t("حالت تک‌کلید") : t("چند کلید (چرخش ۴۲۹)")}
                              </button>
                            ) : null}
                          </div>
                        </div>
                        {multiKey ? (
                          <textarea
                            className={field}
                            rows={3}
                            dir="ltr"
                            value={apiKey}
                            onChange={(e) => setApiKey(e.target.value)}
                            placeholder={t("هر خط یک کلید API بچسبانید…")}
                            autoComplete="off"
                          />
                        ) : (
                          <input
                            className={field}
                            dir="ltr"
                            type="password"
                            value={apiKey}
                            onChange={(e) => setApiKey(e.target.value)}
                            placeholder={selected.keyOptional ? t("اختیاری") : (selected.placeholder || t("کلید را اینجا بچسبانید…"))}
                            autoComplete="off"
                          />
                        )}
                      </div>
                    ) : null}

                    {(selected.kind === "openai" || selected.customClaude) ? (
                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="block sm:col-span-2">
                          <span className="mb-1 flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground">
                            <span>{selected.customClaude ? t("نام مدل اصلی") : t("مدل پیش‌فرض")}</span>
                            {selected.kind === "openai" && selected.preset !== "gemini-web" ? (
                              <button
                                type="button"
                                onClick={probeDraftModels}
                                disabled={probing}
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline disabled:opacity-50"
                              >
                                {probing ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}
                                {t("خواندن زندهٔ مدل‌ها از سرویس")}
                              </button>
                            ) : null}
                          </span>
                          {probedModels.length > 0 && !selected.customClaude ? (
                            <div className="space-y-1.5">
                              <select className={field} dir="ltr" value={model} onChange={(e) => setModel(e.target.value)}>
                                <option value="">{t("خودکار (پیشنهادی)")}</option>
                                {probedModels.map((m) => (
                                  <option key={m.id} value={m.id}>{m.name && m.name !== m.id ? `${m.name} (${m.id})` : m.id}</option>
                                ))}
                              </select>
                              <input
                                className={`${field} text-xs`}
                                dir="ltr"
                                value={model}
                                onChange={(e) => setModel(e.target.value)}
                                placeholder={t("یا شناسهٔ دلخواه مدل را تایپ کنید…")}
                              />
                            </div>
                          ) : (
                            <input
                              className={field}
                              dir="ltr"
                              value={model}
                              onChange={(e) => setModel(e.target.value)}
                              placeholder={selected.defaultModel || (selected.customClaude ? "claude-sonnet-4-5" : "gpt-4o")}
                            />
                          )}
                        </label>

                        {selected.customClaude ? (
                          <>
                            <label className="block">
                              <span className={labelCls}>{t("مدل سریع/کوچک (اختیاری)")}</span>
                              <input className={field} dir="ltr" value={smallModel} onChange={(e) => setSmallModel(e.target.value)} placeholder="claude-haiku-4-5" />
                            </label>
                            <label className="block">
                              <span className={labelCls}>{t("پنجرهٔ کانتکست به توکن (اختیاری)")}</span>
                              <input className={field} dir="ltr" inputMode="numeric" value={contextWindow} onChange={(e) => setContextWindow(e.target.value.replace(/[^\d]/g, ""))} placeholder="200000" />
                            </label>
                          </>
                        ) : null}
                      </div>
                    ) : null}

                    {probeResult ? <ProbeResult result={probeResult} /> : null}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={saveDirectEngine}
                        disabled={saving}
                        className="press inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2.5 text-xs font-medium text-primary-foreground disabled:opacity-60"
                      >
                        {saving ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
                        {t("ذخیره و آزمایش اتصال")}
                      </button>
                      {createdId && probeResult && !probeResult.ok ? (
                        <button
                          type="button"
                          onClick={resetAndClose}
                          className="press rounded-xl border bg-background px-3.5 py-2.5 text-xs text-muted-foreground hover:text-foreground"
                        >
                          {t("نگه داشتن و بستن")}
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                {/* ACP Agent Environment Variables + Interactive Login */}
                {selected.flowType === "acp" ? (
                  <div className="space-y-4">
                    <div className="space-y-2.5 rounded-2xl border bg-card p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h4 className="text-xs font-semibold">{t("متغیرهای محیطی ایجنت (اختیاری — برای احراز هویت با کلید API)")}</h4>
                          <p className="text-[11px] text-muted-foreground">
                            {t("اگر این ایجنت با متغیر محیطی کار می‌کند، کلیدش را اینجا اضافه کنید؛ مقادیر در خزانهٔ رمزنگاری‌شده ذخیره می‌شوند.")}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setAcpEnvRows((r) => [...r, { key: "", value: "" }])}
                          className="press rounded-lg border px-2.5 py-1 text-xs font-medium text-primary hover:bg-primary/5"
                        >
                          {t("+ افزودن متغیر")}
                        </button>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {ACP_COMMON_ENV_KEYS.map((presetKey) => (
                          <button
                            key={presetKey}
                            type="button"
                            onClick={() => {
                              if (!acpEnvRows.some((r) => r.key === presetKey)) {
                                setAcpEnvRows((r) => [...r, { key: presetKey, value: "" }]);
                              }
                            }}
                            className="rounded-md border bg-muted/40 px-2 py-0.5 font-mono text-[10px] text-muted-foreground hover:border-primary/40 hover:text-foreground"
                            dir="ltr"
                          >
                            + {presetKey}
                          </button>
                        ))}
                      </div>

                      {acpEnvRows.map((row, idx) => (
                        <div key={idx} className="grid gap-2 sm:grid-cols-[200px_1fr_auto]">
                          <input
                            className={`${field} font-mono text-xs`}
                            dir="ltr"
                            value={row.key}
                            onChange={(e) => setAcpEnvRows((arr) => arr.map((it, j) => (j === idx ? { ...it, key: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, "") } : it)))}
                            placeholder="OPENAI_API_KEY"
                          />
                          <input
                            className={`${field} font-mono text-xs`}
                            dir="ltr"
                            type="password"
                            autoComplete="off"
                            value={row.value}
                            onChange={(e) => setAcpEnvRows((arr) => arr.map((it, j) => (j === idx ? { ...it, value: e.target.value } : it)))}
                            placeholder={t("مقدار کلید…")}
                          />
                          <button
                            type="button"
                            onClick={() => setAcpEnvRows((arr) => arr.filter((_, j) => j !== idx))}
                            className="rounded-lg border px-2.5 py-1 text-xs text-bad hover:bg-bad/10"
                          >
                            {t("حذف")}
                          </button>
                        </div>
                      ))}

                      {hasAcpEnvFilled ? (
                        <div className="pt-1">
                          <button
                            type="button"
                            onClick={saveDirectEngine}
                            disabled={saving}
                            className="press inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-xs font-medium text-primary-foreground disabled:opacity-60"
                          >
                            {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
                            {t("ساخت موتور با همین متغیرهای محیطی")}
                          </button>
                        </div>
                      ) : null}
                    </div>

                    <div className="space-y-2">
                      <span className="block px-1 text-xs font-semibold text-muted-foreground">
                        {hasAcpEnvFilled ? t("یا ورود تعاملی از طریق برنامهٔ خود ایجنت:") : t("ورود تعاملی با اکانت ایجنت:")}
                      </span>
                      <PlanSignin
                        id={ensureOAuthAccount}
                        plan="acp"
                        onDone={async (id) => {
                          await onAdded?.(id);
                          resetAndClose();
                        }}
                      />
                    </div>
                  </div>
                ) : null}

                {/* Interactive OAuth Flows */}
                {selected.flowType === "claude" ? (
                  <ClaudeSignin
                    id={ensureOAuthAccount}
                    onDone={async (id) => {
                      await onAdded?.(id);
                      resetAndClose();
                    }}
                  />
                ) : null}

                {selected.flowType === "plan" ? (
                  <PlanSignin
                    id={ensureOAuthAccount}
                    plan={selected.plan}
                    onDone={async (id) => {
                      await onAdded?.(id);
                      resetAndClose();
                    }}
                  />
                ) : null}

                {selected.flowType === "mint" ? (
                  <OAuthMintSignin
                    id={ensureOAuthAccount}
                    method={selected.mintMethod}
                    allowQoderSiteSwitch={Boolean(selected.allowQoderSiteSwitch)}
                    onDone={async (id) => {
                      await onAdded?.(id);
                      resetAndClose();
                    }}
                  />
                ) : null}
              </div>
            )}
    </div>
  );
}

// On <body> in the page's direction (audit 12-17: rendered inside Settings it fell under the
// settings' own stacking layers, and its dir was fixed to rtl for English too). A Radix dialog:
// focus stays inside, Esc and a click outside close it, scroll is locked.
export function AddEngineDrawer({ open, onClose, data, onAdded }) {
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose?.()}>
    <AnimatePresence>
      {open ? (
        <Dialog.Portal forceMount>
        <div className="fixed inset-0 z-[60] flex justify-end" dir={isRtl ? "rtl" : "ltr"}>
          <Dialog.Overlay asChild forceMount>
          <motion.div
            key="backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="fixed inset-0 bg-black/50 backdrop-blur-[2px]"
          />
          </Dialog.Overlay>
          <Dialog.Content asChild forceMount aria-describedby={undefined} aria-label={t("افزودن موتور هوش مصنوعی")}>
          <motion.div
            key="drawer"
            initial={{ x: "-100%", opacity: 0.6 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: "-100%", opacity: 0.6 }}
            transition={{ type: "spring", damping: 30, stiffness: 320 }}
            className="relative z-10 flex h-full w-full max-w-2xl flex-col border-s bg-background shadow-2xl"
          >
            <EnginePicker data={data} onAdded={onAdded} onClose={onClose} Title={Dialog.Title} />
          </motion.div>
          </Dialog.Content>
        </div>
        </Dialog.Portal>
      ) : null}
    </AnimatePresence>
    </Dialog.Root>
  );
}
