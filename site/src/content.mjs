// Every word on the landing page, in English and Persian. build.mjs renders one template with each.
// Keep claims honest: each one below was checked against apps/ and modules/ (see the PR that added
// this file). Griffin is source-available (Elastic License 2.0), never "open source".

export const REPO = "https://github.com/paziresh24/Griffin";
export const SITE = "https://griffin.paziresh24.com";
export const CMD = "curl -fsSL https://griffin.paziresh24.com/install.sh | sh";

const blob = (p) => `${REPO}/blob/main/${p}`;

export const en = {
  lang: "en", dir: "ltr", path: "/", other: { href: "fa/", label: "فارسی", lang: "fa" },
  title: "Griffin: a self-hosted team of AI agents, on your own server",
  description:
    "Griffin is a source-available, self-hosted platform for a small team of AI agents. Run them on Claude, Codex, Cursor or any OpenAI-compatible model, talk to them from the web, Telegram, Bale or MCP, and approve risky actions with one tap.",
  ogLocale: "en_US",
  skip: "Skip to content",
  nav: [["#how", "How it works"], ["#features", "Features"], ["#security", "Security"], ["#docs", "Docs"], ["#faq", "FAQ"]],
  github: "GitHub",
  star: "Star",
  eyebrow: "Source-available · Self-hosted · Elastic License 2.0",
  h1: ["Your own team of AI agents,", "on your own server."],
  lead:
    "Griffin runs a small team of AI agents on a machine you control. Bring the model you already pay for and talk to them from the web, Telegram, Bale or Claude Code. When a job, a colleague or another agent wants to do something irreversible, it waits for your one-tap approval.",
  installLabel: "Install on a Linux server",
  copy: "Copy", copied: "Copied",
  installNote: `Checks the machine, installs Docker if it is missing, and starts Griffin. Prefer Docker or source? See the <a href="${REPO}#quick-start">quick start</a>.`,
  ctaDocs: "Read the docs", ctaGithub: "View on GitHub",
  heroAlt: "Griffin's web panel: the assistant answers a question with a table of what it can do, after checking its saved notes and scheduled jobs",
  heroCaption: "The real Griffin UI, running in demo mode with sample data.",
  worksWith: "Works with",
  engines: ["Claude (subscription or API key)", "ChatGPT / Codex", "Cursor", "Antigravity", "OpenRouter", "Ollama", "Any OpenAI-compatible API"],
  channelsLabel: "Talk to it from",
  channels: ["Web panel & phone", "Telegram bot", "Your Telegram account", "Bale bot", "Claude Code & other MCP clients", "Terminal"],

  howKicker: "How it works", howTitle: "From an empty server to a working assistant in three steps",
  steps: [
    ["Run one command", "On a Linux server, the installer checks the machine, installs Docker if needed, pulls the image and starts Griffin with its secrets broker. Run the same line again to update: the new version only replaces the old one once it is healthy."],
    ["Follow the setup wizard", "Sign in with your Claude or ChatGPT subscription, or paste an API key. Each engine is tested with a real call on the spot, and a failure says why in plain words. Then name your assistant and, if you like, connect Telegram or Bale."],
    ["Hand it work", "Chat in the panel or a messenger, schedule jobs, add specialist agents, and let colleagues or other agents call it, each with only the tools you allow."],
  ],
  setupAlt: "Griffin's first-run setup wizard: sign in with an AI subscription, or use an API key or a local model",

  featKicker: "Features", featTitle: "What you get",
  features: [
    ["Agents that delegate", "Agents are rows in a table, not code. Each has its own instructions, engine and tools, and hands subtasks to the others without blocking your chat."],
    ["Permissions per caller", "Decide who may call which tool: you, another agent, a scheduled job, a colleague on a messenger or an MCP client. A tool a caller was not given does not exist for that run."],
    ["One-tap approvals", "Irreversible actions in runs you did not start, such as destructive SQL, a git push or a CDN change, stop and ask you with buttons in the panel or Telegram. Unattended runs refuse instead of guessing."],
    ["Secrets out of the prompt", "A separate broker process keeps credentials encrypted and exposes typed tools. The process that runs the model has no shell and no infrastructure credentials."],
    ["Telegram and Bale", "Talk to your assistant through Telegram or Bale bots, or let it answer from your own Telegram account. An inbox mode sends nothing without you."],
    ["Scheduled jobs", "A job is a prompt with a trigger (a schedule, a button or a webhook). It runs in its own chat and delivers the answer, charts included, where you want it."],
    ["Charts, tables and files", "Agents draw Vega-Lite charts from real rows, and images, PDF, Markdown and CSV show inline. The same chart goes to Telegram as an image."],
    ["MCP both ways", "Claude Code, Cursor or any MCP client can hand Griffin a task and follow it to the end. Griffin can also use your own MCP servers."],
    ["Built for a small team", "Team mode adds member accounts with personal tokens, passkeys and two-step sign-in. Each member gets their own assistant name, notes and messenger bot."],
  ],
  more: "Also included: failover between several accounts when one hits its limit, a sandboxed browser with saved logins, web search for every engine, voice input, token usage by chat, scheduled backups and a health check that repairs what it safely can.",

  spotKicker: "See it", spotTitle: "Real screens, not mockups",
  spots: [
    ["approve", "It asks before it acts", "When a decision is yours, Griffin stops and asks in one card, with suggested answers and room for your own. The same card arrives as buttons in Telegram.", "A question card in a Griffin chat: who should the weekly summary go to, with two suggested answers"],
    ["chart", "Answers you can use", "Ask for numbers and you get a chart drawn from the actual rows, with a table view and a download, not a paragraph of guesses.", "A line chart of activity over 24 hours, drawn by the agent inside the chat and labelled as demo data"],
    ["phone", "In your pocket", "The panel works on a phone and installs as an app. Or skip the panel and use Telegram or Bale.", "The same chart conversation on a phone screen"],
  ],

  secKicker: "Security and self-hosting", secTitle: "The model does the thinking. You keep the keys.",
  sec: [
    ["Your server, your data", "Chats, files, notes and browser sessions stay in Docker volumes on your machine. There is no SaaS control plane and no per-seat fee."],
    ["Credentials stay in the broker", "Tools that use a credential (a cluster, a router, a CDN) never hand it to the model. They are encrypted at rest (AES-256-GCM), or kept in OpenBao or Infisical."],
    ["Guards in code, not in prompts", "Tool access is filtered per caller before the model sees it. Write tools are narrow by design, and every approval answer is recorded."],
    ["Honest limits", "Tools whose job is to read a secret (for example <code>infisical_get</code>) do return the value; remove them from a caller if that caller should never see one. Sign-in is a local token, passkey or two-step code, so put the panel behind TLS you control."],
  ],
  secLink: ["Read the security policy", blob("SECURITY.md")],

  cmpKicker: "Why Griffin", cmpTitle: "How it compares",
  cmpCols: ["", "Griffin", "Hosted AI assistant", "Your own scripts and bots"],
  cmpRows: [
    ["Runs on your server", "Yes", "No", "Yes"],
    ["Use the model subscription you already have", "Claude, ChatGPT, Cursor, local", "Their model", "If you wire it"],
    ["Approval before irreversible actions", "Built in", "Varies", "Build it yourself"],
    ["Tool permissions per caller", "Built in", "Rarely", "Build it yourself"],
    ["Web, Telegram, Bale and MCP", "Built in", "Some", "One integration at a time"],
    ["Cost", "Free to self-host", "Per seat, per month", "Your time"],
  ],

  docsKicker: "Docs", docsTitle: "Go deeper",
  docs: [
    ["Quick start", "Install with one command, Docker or from source.", `${REPO}#quick-start`],
    ["Architecture", "Two processes and one socket: why the model never holds a credential.", "architecture.html"],
    ["Agents", "What an agent is made of, and who may call it with which tools.", "agents.html"],
    ["Configuration", "Environment variables, engines, the broker and your own systems.", "configuration.html"],
    ["Interfaces", "Web, terminal, HTTP API, MCP, messengers and jobs.", "interfaces.html"],
    ["Use as an MCP server", "Let Claude Code or Cursor delegate tasks to Griffin.", "mcp-server.html"],
    ["Guides", "Telegram assistants, local LLMs, tool permissions.", "guides/"],
    ["Contributing", "Run it locally, where things live, how to send a PR.", blob("CONTRIBUTING.md")],
  ],

  licKicker: "License", licTitle: "Source-available, free to self-host",
  licBody: "Griffin is released under the <a href=\"" + blob("LICENSE") + "\">Elastic License 2.0</a>. You may use, change and run it for yourself or your own organization, for free. What you may not do is sell Griffin to others as a hosted or managed service. Because of that one limit, Griffin is source-available rather than open source.",

  faqKicker: "FAQ", faqTitle: "Questions",
  faq: [
    ["What do I need to run it?", "A Linux server with 1 GB of RAM or more and 3 GB of free disk. The installer adds Docker if it is missing. x86_64 servers pull a ready image; on arm64 the installer builds it from source, which takes longer."],
    ["Which AI models can it use?", "Claude through a subscription sign-in or an API key, ChatGPT/Codex, Cursor, Antigravity, OpenRouter, a local Ollama, or any OpenAI-compatible endpoint. Each agent picks its own engine and model, and you can add several accounts so work moves on when one hits its limit."],
    ["Is it open source?", "Not by the formal definition. The code is public and you may use, change and self-host it for free, but the Elastic License 2.0 does not allow offering Griffin to third parties as a hosted service. That makes it source-available."],
    ["Can my team use one Griffin?", "Yes. Choose Team mode in the setup wizard and invite members. The owner manages the install; members sign in with their own token or passkey and get their own assistant name, notes and messenger bot."],
    ["How do I reach the panel after installing?", "The installer prints the address to open and how to get your sign-in token. For a team, put Griffin behind your own domain with HTTPS."],
    ["How do I update?", "Run the install command again. The new version replaces the old one only once it passes a health check, and your data stays in its Docker volumes. Griffin also shows a notice in the sidebar when a new version is out."],
    ["Can I try it without an API key?", "Yes. Start it with <code>GRIFFIN_DEMO=1</code> and a scripted stand-in replaces the model. Every screenshot on this page comes from that demo."],
  ],

  footTag: "A self-hosted team of AI agents.",
  foot: [["GitHub", REPO], ["Releases", `${REPO}/releases`], ["Security", blob("SECURITY.md")], ["License", blob("LICENSE")], ["Guides", "guides/"]],
  footLegal: "Griffin is source-available under the Elastic License 2.0. Built by Paziresh24.",
};

export const fa = {
  lang: "fa", dir: "rtl", path: "/fa/", other: { href: "../", label: "English", lang: "en" },
  title: "گریفین | تیم ایجنت‌های هوش مصنوعی روی سرور خودتان",
  description:
    "گریفین سکویی سورس‌باز و خودمیزبان برای یک تیم کوچک از ایجنت‌های هوش مصنوعی است: با Claude، Codex، Cursor یا هر مدل سازگار با OpenAI کار می‌کند، از پنل وب، تلگرام، بله یا MCP فرمان می‌گیرد و برای کارهای حساس با یک دکمه از شما اجازه می‌گیرد.",
  ogLocale: "fa_IR",
  skip: "رفتن به محتوا",
  nav: [["#how", "چطور کار می‌کند"], ["#features", "امکانات"], ["#security", "امنیت"], ["#docs", "مستندات"], ["#faq", "پرسش‌ها"]],
  github: "گیت‌هاب",
  star: "ستاره",
  eyebrow: "سورس‌باز · روی سرور خودتان · Elastic License 2.0",
  h1: ["تیم ایجنت‌های هوش مصنوعی شما،", "روی سرور خودتان."],
  lead:
    "گریفین یک تیم کوچک از ایجنت‌های هوش مصنوعی را روی سروری که مال خودتان است اجرا می‌کند. همان مدلی را که اشتراکش را دارید وصل کنید و از پنل وب، تلگرام، بله یا Claude Code کار بسپارید. اگر یک جاب، همکار یا ایجنت دیگر بخواهد کار برگشت‌ناپذیری انجام دهد، منتظر تأیید یک‌دکمه‌ای شما می‌ماند.",
  installLabel: "نصب روی سرور لینوکس",
  copy: "کپی", copied: "کپی شد",
  installNote: `سرور را بررسی می‌کند، اگر Docker نباشد نصبش می‌کند و گریفین را بالا می‌آورد. با Docker یا از سورس؟ <a href="${REPO}#quick-start">راهنمای شروع</a> را ببینید.`,
  ctaDocs: "مستندات", ctaGithub: "گریفین در گیت‌هاب",
  heroAlt: "پنل وب گریفین: دستیار پس از دیدن یادداشت‌ها و جاب‌های زمان‌بندی‌شده، با یک جدول می‌گوید چه کارهایی از دستش برمی‌آید",
  heroCaption: "رابط واقعی گریفین، در حالت نمایشی با دادهٔ نمونه.",
  worksWith: "با این موتورها کار می‌کند",
  engines: ["Claude (اشتراک یا کلید API)", "ChatGPT / Codex", "Cursor", "Antigravity", "OpenRouter", "Ollama", "هر API سازگار با OpenAI"],
  channelsLabel: "از این‌جاها با آن حرف بزنید",
  channels: ["پنل وب و گوشی", "ربات تلگرام", "اکانت تلگرام خودتان", "ربات بله", "Claude Code و کلاینت‌های MCP", "ترمینال"],

  howKicker: "چطور کار می‌کند", howTitle: "از سرور خالی تا دستیار آماده، در سه قدم",
  steps: [
    ["یک دستور اجرا کنید", "روی سرور لینوکس، نصب‌کننده سرور را بررسی می‌کند، اگر لازم باشد Docker را نصب می‌کند، ایمیج را می‌گیرد و گریفین را همراه با گاوصندوق رمزها بالا می‌آورد. برای به‌روزرسانی همان دستور را دوباره بزنید؛ نسخهٔ تازه فقط وقتی سالم بالا آمد جای قبلی را می‌گیرد."],
    ["ویزارد راه‌اندازی را دنبال کنید", "با اشتراک Claude یا ChatGPT وارد شوید یا کلید API بدهید. هر موتور همان لحظه با یک درخواست واقعی آزموده می‌شود و اگر خطا داشت، دلیلش را ساده می‌گوید. بعد برای دستیارتان اسم بگذارید و اگر خواستید تلگرام یا بله را وصل کنید."],
    ["کار بسپارید", "در پنل یا پیام‌رسان گفتگو کنید، جاب زمان‌بندی کنید، ایجنت تخصصی بسازید و بگذارید همکاران یا ایجنت‌های دیگر هم کار بسپارند؛ هر کدام فقط با ابزارهایی که شما اجازه داده‌اید."],
  ],
  setupAlt: "ویزارد اولین اجرای گریفین: ورود با اشتراک هوش مصنوعی، یا استفاده از کلید API یا مدل محلی",

  featKicker: "امکانات", featTitle: "چه چیزهایی دارد",
  features: [
    ["ایجنت‌هایی که کار را تقسیم می‌کنند", "ایجنت‌ها ردیف‌های یک جدول‌اند، نه کد. هر کدام دستورالعمل، موتور و ابزار خودش را دارد و بی‌آن‌که گفتگوی شما معطل بماند، بخشی از کار را به دیگری می‌سپارد."],
    ["اجازه برای هر فراخواننده", "تعیین کنید چه کسی به کدام ابزار دسترسی دارد: خودتان، ایجنت دیگر، جاب زمان‌بندی‌شده، همکار در پیام‌رسان یا کلاینت MCP. ابزاری که به فراخواننده داده نشده، برای آن اجرا اصلاً وجود ندارد."],
    ["تأیید با یک دکمه", "کارهای برگشت‌ناپذیر در اجراهایی که شما شروع نکرده‌اید، مثل SQL مخرب، git push یا تغییر CDN، می‌ایستند و با دکمه در پنل یا تلگرام از شما می‌پرسند. اجرای بی‌ناظر به‌جای حدس زدن، رد می‌کند."],
    ["رمزها بیرون از پرامپت", "یک فرایند جدا به نام بروکر، رمزها را رمزنگاری‌شده نگه می‌دارد و ابزارهای مشخص در اختیار می‌گذارد. فرایندی که مدل را اجرا می‌کند نه شل دارد، نه رمز زیرساخت."],
    ["تلگرام و بله", "از ربات تلگرام یا بله با دستیارتان حرف بزنید، یا بگذارید از اکانت تلگرام خودتان جواب بدهد. در حالت صندوق، هیچ پیامی بدون شما فرستاده نمی‌شود."],
    ["جاب‌های زمان‌بندی‌شده", "هر جاب یک پرامپت است با یک محرک (زمان‌بندی، دکمه یا وبهوک). در گفتگوی جدای خودش اجرا می‌شود و جواب را، با نمودار، هر جا بخواهید می‌فرستد."],
    ["نمودار، جدول و فایل", "ایجنت‌ها از ردیف‌های واقعی داده نمودار Vega-Lite می‌کشند و تصویر، PDF، Markdown و CSV همان‌جا نمایش داده می‌شود. همان نمودار به‌صورت عکس به تلگرام هم می‌رود."],
    ["MCP در هر دو جهت", "Claude Code، Cursor یا هر کلاینت MCP می‌تواند کاری را به گریفین بسپارد و تا آخر دنبالش کند. گریفین هم می‌تواند از سرورهای MCP شما استفاده کند."],
    ["برای یک تیم کوچک", "حالت تیمی، حساب اعضا را با توکن شخصی، پس‌کی و ورود دومرحله‌ای اضافه می‌کند. هر عضو اسم دستیار، یادداشت‌ها و ربات پیام‌رسان خودش را دارد."],
  ],
  more: "این‌ها هم هست: جابه‌جایی خودکار بین چند اکانت وقتی سقف یکی پر شد، مرورگر ایزوله با لاگین‌های ذخیره‌شده، جست‌وجوی وب برای همهٔ موتورها، ورودی صوتی، مصرف توکن هر گفتگو، پشتیبان‌گیری زمان‌بندی‌شده و بررسی سلامتی که هر چه را بی‌خطر است خودش درست می‌کند.",

  spotKicker: "در عمل", spotTitle: "صفحه‌های واقعی، نه ماکاپ",
  spots: [
    ["approve", "پیش از اقدام می‌پرسد", "وقتی تصمیم با شماست، گریفین می‌ایستد و در یک کارت می‌پرسد؛ با پاسخ‌های پیشنهادی و جا برای جواب خودتان. همین کارت در تلگرام به شکل دکمه می‌رسد.", "کارت سؤال در گفتگوی گریفین: خلاصهٔ هفتگی برای چه کسی برود، با دو پاسخ پیشنهادی"],
    ["chart", "جوابی که به کار می‌آید", "عدد بخواهید، نموداری می‌گیرید که از خود داده‌ها کشیده شده، با نمای جدول و دکمهٔ دانلود؛ نه یک پاراگراف حدس.", "نمودار خطی فعالیت ۲۴ ساعت اخیر که ایجنت در گفتگو کشیده و با برچسب دادهٔ نمایشی مشخص شده"],
    ["phone", "همیشه همراه", "پنل روی گوشی کامل کار می‌کند و مثل اپ نصب می‌شود. یا اصلاً سراغ پنل نروید و از تلگرام و بله کار بسپارید.", "همان گفتگوی نمودار روی صفحهٔ گوشی"],
  ],

  secKicker: "امنیت و میزبانی", secTitle: "مدل فکر می‌کند. کلید دست شماست.",
  sec: [
    ["سرور شما، دادهٔ شما", "گفتگوها، فایل‌ها، یادداشت‌ها و نشست‌های مرورگر در والیوم‌های Docker روی سرور خودتان می‌ماند. کنترل‌پنل ابری و هزینهٔ ماهانهٔ «به ازای هر نفر» ندارد."],
    ["رمزها در بروکر می‌مانند", "ابزارهایی که با رمز کار می‌کنند (کلاستر، روتر، CDN) هرگز آن را به مدل نمی‌دهند. رمزها رمزنگاری‌شده (AES-256-GCM) یا در OpenBao و Infisical نگه داشته می‌شوند."],
    ["محافظت در کد، نه در پرامپت", "دسترسی به ابزار پیش از رسیدن به مدل برای هر فراخواننده فیلتر می‌شود. ابزارهای نوشتنی عمداً محدودند و هر پاسخ تأیید ثبت می‌شود."],
    ["محدودیت‌ها، صادقانه", "ابزارهایی که کارشان خواندن رمز است (مثل <code>infisical_get</code>) مقدار را برمی‌گردانند؛ اگر فراخواننده‌ای نباید رمز ببیند، آن‌ها را از دسترسش بردارید. ورود با توکن محلی، پس‌کی یا کد دومرحله‌ای است؛ پس پنل را پشت HTTPS خودتان بگذارید."],
  ],
  secLink: ["سیاست امنیتی را بخوانید", blob("SECURITY.md")],

  cmpKicker: "چرا گریفین", cmpTitle: "در مقایسه با بقیه",
  cmpCols: ["", "گریفین", "دستیار ابری", "اسکریپت و ربات خودتان"],
  cmpRows: [
    ["روی سرور خودتان", "بله", "نه", "بله"],
    ["استفاده از اشتراک مدلی که دارید", "Claude، ChatGPT، Cursor، محلی", "مدل خودشان", "اگر خودتان وصلش کنید"],
    ["تأیید پیش از کار برگشت‌ناپذیر", "آماده", "متفاوت", "باید بسازید"],
    ["اجازهٔ ابزار برای هر فراخواننده", "آماده", "به‌ندرت", "باید بسازید"],
    ["وب، تلگرام، بله و MCP", "آماده", "بعضی", "یکی‌یکی"],
    ["هزینه", "میزبانی رایگان", "ماهانه، به ازای هر نفر", "وقت خودتان"],
  ],

  docsKicker: "مستندات", docsTitle: "بیشتر بخوانید",
  docs: [
    ["شروع سریع", "نصب با یک دستور، با Docker یا از سورس.", `${REPO}#quick-start`],
    ["معماری", "دو فرایند و یک سوکت: چرا مدل هیچ رمزی در دست ندارد.", "../architecture.html"],
    ["ایجنت‌ها", "ایجنت از چه ساخته شده و چه کسی با چه ابزاری صدایش می‌زند.", "../agents.html"],
    ["پیکربندی", "متغیرهای محیطی، موتورها، بروکر و سیستم‌های خودتان.", "../configuration.html"],
    ["ایجنت هوش مصنوعی چیست", "راهنمای فارسی: ایجنت چه فرقی با چت‌بات دارد.", "ai-agent.html"],
    ["ربات تلگرام هوشمند", "دستیار تلگرامی روی سرور خودتان.", "telegram-ai-bot.html"],
    ["معماری چندایجنتی", "تقسیم کار بین ایجنت‌ها، در عمل.", "multi-agent-architecture.html"],
    ["مشارکت", "اجرای محلی، ساختار کد و فرستادن PR.", blob("CONTRIBUTING.md")],
  ],

  licKicker: "مجوز", licTitle: "سورس‌باز، با میزبانی رایگان",
  licBody: "گریفین با <a href=\"" + blob("LICENSE") + "\">Elastic License 2.0</a> منتشر شده است. می‌توانید آن را برای خودتان یا سازمان خودتان رایگان استفاده کنید، تغییر دهید و اجرا کنید. تنها کاری که مجاز نیست، فروش گریفین به دیگران به‌شکل سرویس میزبانی‌شده است. به همین یک محدودیت، گریفین «سورس‌باز» (source-available) است و طبق تعریف رسمی «اوپن‌سورس» حساب نمی‌شود.",

  faqKicker: "پرسش‌ها", faqTitle: "پرسش‌های پرتکرار",
  faq: [
    ["برای نصب چه لازم دارم؟", "یک سرور لینوکس با دست‌کم ۱ گیگابایت رم و ۳ گیگابایت فضای خالی. اگر Docker نصب نباشد، نصب‌کننده نصبش می‌کند. روی سرور x86_64 ایمیج آماده دریافت می‌شود و روی arm64 از سورس ساخته می‌شود که بیشتر طول می‌کشد."],
    ["با چه مدل‌هایی کار می‌کند؟", "Claude با ورود اشتراکی یا کلید API، ChatGPT/Codex، Cursor، Antigravity، OpenRouter، Ollama محلی یا هر سرویس سازگار با OpenAI. هر ایجنت موتور و مدل خودش را دارد و می‌توانید چند اکانت اضافه کنید تا اگر سقف یکی پر شد، کار با بعدی ادامه پیدا کند."],
    ["اوپن‌سورس است؟", "طبق تعریف رسمی نه. کد عمومی است و استفاده، تغییر و نصب روی سرور خودتان رایگان است، اما Elastic License 2.0 اجازه نمی‌دهد گریفین را به‌شکل سرویس میزبانی‌شده به دیگران ارائه کنید. به همین دلیل «سورس‌باز» است."],
    ["تیم ما می‌تواند از یک گریفین استفاده کند؟", "بله. در ویزارد حالت تیمی را انتخاب کنید و اعضا را دعوت کنید. مالک نصب را مدیریت می‌کند؛ اعضا با توکن یا پس‌کی خودشان وارد می‌شوند و اسم دستیار، یادداشت‌ها و ربات پیام‌رسان خودشان را دارند."],
    ["بعد از نصب پنل را چطور باز کنم؟", "نصب‌کننده در پایان، آدرس پنل و راه گرفتن توکن ورود را چاپ می‌کند. برای استفادهٔ تیمی، گریفین را پشت دامنهٔ خودتان با HTTPS بگذارید."],
    ["چطور به‌روزش کنم؟", "همان دستور نصب را دوباره اجرا کنید. نسخهٔ تازه فقط وقتی از بررسی سلامت رد شد جای قبلی را می‌گیرد و داده‌هایتان در والیوم‌های Docker می‌ماند. گریفین هم وقتی نسخهٔ تازه بیاید، در نوار کناری خبر می‌دهد."],
    ["بدون کلید API می‌شود امتحانش کرد؟", "بله. با <code>GRIFFIN_DEMO=1</code> اجرا کنید تا یک نسخهٔ نمایشی جای مدل را بگیرد. همهٔ تصویرهای این صفحه از همان حالت نمایشی گرفته شده‌اند."],
  ],

  footTag: "تیم ایجنت‌های هوش مصنوعی روی سرور خودتان.",
  foot: [["گیت‌هاب", REPO], ["نسخه‌ها", `${REPO}/releases`], ["امنیت", blob("SECURITY.md")], ["مجوز", blob("LICENSE")], ["راهنماها (انگلیسی)", "../guides/"]],
  footLegal: "گریفین با Elastic License 2.0 به‌صورت سورس‌باز منتشر شده است. ساختهٔ پذیرش۲۴.",
};
