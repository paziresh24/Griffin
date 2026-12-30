import { genv, setConfigOverrides } from "./env.mjs";
import { tr } from "./i18n.mjs";

// Settings that used to need an env edit and a redeploy (nobody should have to leave the UI or CLI to
// set an install up). Each one is still read through genv(), so the env stays the fallback; a
// value set here (kv "config") wins. live:false ones are read once at start — the UI says so and
// offers a restart. Paths, ports and the broker socket stay deploy-time on purpose.
// i18n-dynamic-start
export const CONFIG_SCHEMA = [
  { key: "LANGUAGE", label: "زبان پیش‌فرض این نصب: fa = فارسی، en = انگلیسی. پیام‌های سرور، تلگرام و صفحهٔ کسی که خودش زبانی انتخاب نکرده با همین است؛ هر کس از منوی کاربر یا تنظیمات زبان خودش را عوض می‌کند. اولین راه‌اندازی خودکار تعیینش می‌کند", options: ["fa", "en"], live: true },
  { key: "SIGNATURE", label: "امضای زیر پیام‌هایی که دستیار می‌فرستد (پیش‌فرض: «— نام دستیار»). {name} = نام دستیار، {owner} = نام شما، {product} = نام محصول؛ مثلاً «— {name}، دستیارِ {owner} · {product}»", live: true },
  { key: "OWNER_INFISICAL_PROJECTS", label: "پروژه‌های Infisical خود شما (نام یا شناسه، با ویرگول). خواندن و نوشتن سکرت در هر پروژهٔ دیگری اول از شما تأیید می‌گیرد؛ خالی = هر پروژه یک بار در هر گفتگو تأیید می‌گیرد", live: true },
  { key: "SETUP_ACCESS", label: "برای پرامپت راه‌اندازی: دسترسی‌ها کجاست (بدون رمز). مثلاً «شل سرور و توکن owner در Infisical پروژهٔ x، prod، مسیر /setup: کلیدهای HOST/USER/PASSWORD و OWNER_TOKEN»", live: true },
  { key: "INSTALL_MODE", label: "حالت نصب: personal = غیرمتمرکز، هر نفر گریفین خودش را دارد و همکاران از راه شبکهٔ ایجنت‌ها و پیام‌رسان به او می‌رسند (پیش‌فرض)؛ central = متمرکز، یک گریفین برای چند نفر که هر کدام دستیار خودش را دارد. هیچ‌کدام شبکهٔ ایجنت‌ها یا ابزاری را خاموش نمی‌کند", options: ["personal", "central"], live: true },
  { key: "REQUIRE_2FA", label: "اجبار ورود دومرحله‌ای: off = اختیاری (پیش‌فرض، به همه پیشنهاد می‌شود)؛ owner = فقط مالک؛ members = همهٔ اعضا؛ all = مالک و همهٔ اعضا. تا کسی که اجباری است راه‌اندازی نکرده، صفحه‌اش فقط راه‌اندازی ورود دومرحله‌ای را باز می‌کند؛ برای عضو، پس‌کی هم کافی است", options: ["off", "owner", "members", "all"], live: true },
  { key: "PUBLIC_URL", label: "آدرس عمومی (لینک‌های نمودار/فایل در پیام‌رسان‌ها)", live: false },
  { key: "STORE_URL", label: "آدرس استور افزونه‌ها (مثلاً https://store.example.com)؛ خالی = این نصب به هیچ استوری وصل نیست" },
  { key: "OPS_MODE", label: "اتاق عملیات هشدارها", options: ["off", "record", "critical", "shadow"], live: false },
  { key: "WORKTREE_LINK", label: "فایل‌های ignore‌شدهٔ ریپو (مثل .env یا app.db) که در worktree هر گفتگوی تازه به‌صورت لینک از پوشهٔ اصلی ریپو آورده شوند؛ با ویرگول. ریپو هم می‌تواند فایل .worktreeinclude داشته باشد. فقط فایل‌هایی که git نادیده می‌گیرد", live: true },
  { key: "SELF_HEAL", label: "تعمیر خودکار هر ۱۵ دقیقه (پیش‌فرض روشن)", options: ["on", "off"], live: false },
  { key: "AUTO_CONTINUE", label: "ادامهٔ خودکار گفتگو بعد از بازشدن سقف مصرف (حداکثر سه بار پشت هم؛ هر پیام شما لغوش می‌کند؛ پیش‌فرض روشن)", options: ["on", "off"], live: true },
  { key: "CLAUDE_TOKEN_KEEPER", label: "نگهبان توکن اکانت‌های Claude: قفل تمدیدِ جامانده از پردازهٔ مرده را برمی‌دارد و توکن را چند دقیقه پیش از تمام شدن خودش تمدید می‌کند، تا اجراها با «another Claude Code process is refreshing it» نخوابند (پیش‌فرض خاموش)", options: ["off", "on"], live: true },
  { key: "CLAUDE_USAGE_POLL", label: "خواندن خودکارِ سهم اکانت‌ها از Anthropic روی ساعت (هر ۱۵ دقیقه). خاموش = سهم هر اکانت فقط از گزارش اجرای واقعی خودش پر می‌شود و دکمهٔ «تازه‌سازی» هر اکانت دستی کار می‌کند؛ پخش‌کردن گفتگوها کار می‌کند، ولی گریفین روی ساعت از اکانت‌ها چیزی نمی‌پرسد (پیش‌فرض خاموش)", options: ["off", "on"], live: true },
  { key: "CLAUDE_PROBE", label: "تست سلامت اکانت Claude با یک پیام واقعی، بدون اینکه کسی دکمهٔ «تست» را بزند (باز کردن صفحهٔ موتورها). خاموش = صفحهٔ موتورها فقط وضعیت ثبت‌شدهٔ خود اکانت را نشان می‌دهد و دکمهٔ «تست» همان تست واقعی را دستی می‌کند (پیش‌فرض خاموش)", options: ["off", "on"], live: true },
  { key: "CLAUDE_ORG_LOOKUP", label: "پرسیدن شناسهٔ سازمان هر اکانت Claude با یک درخواست خام، هر ۶ ساعت. خاموش = شناسهٔ سازمان فقط اگر اجرای خود اکانت گزارش کرده باشد نمایش داده می‌شود (پیش‌فرض خاموش)", options: ["off", "on"], live: true },
  { key: "CLAUDE_LANGUAGE_FLAG", label: "فرستادن تنظیم زبان «Persian» در هر اجرای Claude Code. خاموش (پیش‌فرض) = پاسخ فارسی از پرامپت خود دستیار می‌آید، نه از یک تنظیم کلاینت که کلاینت رسمی در حالت عادی ست نمی‌کند", options: ["off", "on"], live: true },
  { key: "CLAUDE_TELEMETRY", label: "اجازهٔ ارسال تله‌متری و گزارش خطای Claude Code به Anthropic (پیش‌فرض خاموش؛ خاموش‌کردن هیچ قابلیتی از دست نمی‌دهد)", options: ["off", "on"], live: true },
  { key: "CLAUDE_PROMPT_APPEND", label: "ضمیمه‌کردن دفترچهٔ قواعد و دانش گریفین به سیستم‌پرامپت هر اجرا (پیش‌فرض روشن). خاموش = همان قواعد از مسیر استاندارد Claude Code (فایل پروژه) خوانده می‌شود؛ برای اکانت‌هایی که می‌خواهید پرامپتشان مثل کلاینت عادی باشد", options: ["on", "off"], live: true },
  { key: "CLAUDE_MAX_CONCURRENT", label: "چند اجرای هم‌زمان روی یک اکانت اشتراکی Claude مجاز است (پیش‌فرض ۲). بیشتر از این، نوبت در صف می‌ماند تا یکی تمام شود", live: true },
  { key: "CLAUDE_BACKGROUND_OFF", label: "کارهای پس‌زمینه (عنوان چت، خلاصه، زیرکار، جاب‌ها) روی اکانت‌های اشتراکی Claude نروند و به موتور یا کلید API دیگری بروند (پیش‌فرض روشن). خاموش = مثل قبل همه‌چیز از همان اکانت‌ها", options: ["on", "off"], live: true },
  { key: "CLAUDE_WARMUP", label: "اکانت تازهٔ Claude در روزهای اول تا سقف نرم روزانه کار کند، نه اینکه یک‌جا کل سهم هفته را بسوزاند (پیش‌فرض روشن)", options: ["on", "off"], live: true },
  { key: "CLAUDE_WARMUP_DAILY_PERCENT", label: "سقف نرم روزانهٔ اکانت تازه (درصد سهم)، در روزهای اول", live: true },
  { key: "CLAUDE_WARMUP_DAYS", label: "چند روز اول اکانت تازه «تازه» حساب شود (پیش‌فرض ۳)", live: true },
  { key: "MODEL_HOLD", label: "نگه‌داشتن گفتگوهای Claude روی Sonnet و تلاش متوسط: on = مدل قوی‌تر (Opus، Fable) یا تلاش بیشتر فقط با تأیید دوم در همان گفتگو؛ off (پیش‌فرض) = مدل و تلاشی که روی موتور یا گفتگو انتخاب شده اجرا می‌شود", live: true },
  { key: "CLAUDE_SOLE_ACCOUNT_BOOST", label: "وقتی فقط یک اکانت Claude سالم دارید، تا ۶ اجرای هم‌زمان روی همان اکانت برود و گرم‌کردن اکانت تازه خاموش شود (پیش‌فرض خاموش؛ روشن‌کردنش مهار ضدبن همان اکانت را دور می‌زند)", options: ["off", "on"], live: true },
  { key: "PLAN_FALLBACK", label: "وقتی سقف پلن یک موتور پر شد: auto = گفتگو خودش به موتور بعدی می‌رود (پیش‌فرض)؛ ask = در گفتگوهای خود شما اول با یک کارت می‌پرسد و تا جواب ندهید عوض نمی‌شود. گفتگوی همکاران و جاب‌ها همیشه خودشان می‌روند", options: ["ask", "auto"], live: true },
  { key: "EQUAL_MODEL_SWITCH", label: "وقتی همهٔ حساب‌های مدلِ انتخاب‌شده پر شدند، گفتگو یا جاب به مدلِ هم‌امتیاز روی پروایدر دیگر برود (مثلاً gemini-4 به Sonnet) به‌جای ماندن تا ریست؛ هرگز به مدل ضعیف‌تر یا سنگین‌تر نمی‌رود (پیش‌فرض روشن)", options: ["on", "off"], live: true },
  { key: "ACCOUNT_BALANCE", label: "پخش گفتگوها و کارهای کوتاه بین اکانت‌های Claude: هر گفتگوی تازه و هر کار کوتاه (اسم چت، پیش‌نویس، بازبین) روی اکانت سالمی می‌رود که بیشترین سهم مانده را دارد (سهم‌ها هر ۱۵ دقیقه بی‌توکن خوانده می‌شود)؛ گفتگو همان‌جا می‌ماند؛ فقط وقتی اکانتش پر شود یا از ۸۵٪ بگذرد و اکانت دیگری خیلی خالی‌تر باشد جابه‌جا می‌شود (پیش‌فرض روشن). off = ترتیب ثابت قبلی", options: ["on", "off"], live: true },
  { key: "CLICK_MAP", label: "نقشهٔ کلیک‌ها: شمارش اینکه کجای صفحه کلیک می‌شود (فقط نام دکمه و بخش، هرگز متن پیام)، کلیک‌های بی‌اثر و دکمه‌های غیرفعال؛ هر ساعت به نصب نگه‌دارنده می‌رود تا پراستفاده‌ترین و بی‌استفاده‌ترین بخش‌ها پیدا شوند (پیش‌فرض روشن)", options: ["on", "off"], live: true },
  { key: "FEEDBACK_AUTO_CHAT", label: "رسیدگی خودکار به بازخوردها: برای هر بازخوردی که به صندوق این نصب می‌رسد (فقط نصب نگه‌دارنده) یک گفتگو ساخته می‌شود که مشکل را بررسی می‌کند، اگر اشکال کد باشد روی شاخه درست می‌کند و MR باز می‌کند؛ مرج و دیپلوی با شما می‌ماند (پیش‌فرض روشن)", options: ["on", "off"], live: true },
  { key: "PROMPT_SUGGESTIONS", label: "پیشنهاد پیام بعدی در کادر (فقط Claude؛ Tab برای پذیرفتن؛ هر پیشنهاد کمی از سهم مصرف می‌برد؛ پیش‌فرض روشن)", options: ["on", "off"], live: true },
  { key: "PRIVATE_SHARE", label: "اشتراکِ خصوصیِ یک گفتگو با یک نفر از راهِ تلگرامِ شما: دعوت و کدِ یک‌بارمصرف به تلگرامِ او می‌رود، فقط روی یک دستگاه باز می‌شود، می‌خواند و یادداشت می‌گذارد و هر وقت بخواهید بسته می‌شود (به اکانت تلگرامِ وصل نیاز دارد؛ پیش‌فرض روشن). خاموش‌کردن لینک‌های ساخته‌شده را متوقف می‌کند ولی نمی‌بندد: با روشن‌کردنِ دوباره برمی‌گردند، مگر آن‌ها را از منوی اشتراک بسته باشید", options: ["on", "off"], live: true },
  { key: "NETWORK_ADMIT", label: "عضو تازهٔ شبکهٔ ایجنت‌ها: auto (پیش‌فرض) هر نصبی روی دامنه‌های شرکت که سلام کند فوراً توکن می‌گیرد؛ owner غیرفعال ساخته می‌شود و کارت «منتظر شما» می‌آید تا مالک در تنظیمات ← همتاها فعالش کند. عضوهای فعلی دست نمی‌خورند", options: ["auto", "owner"], live: true },
  { key: "NETWORK", label: "شبکهٔ ایجنت‌ها: این نصب خودش را به ایجنت‌های همکاران معرفی کند و با آن‌ها حرف بزند (پیش‌فرض روشن). off برای نصب آزمایشی کنار نصب اصلی همان شخص، تا کار همکاران دو جا اجرا نشود", options: ["on", "off"], live: true },
  { key: "NETWORK_DOMAINS", label: "دامنه‌های شبکهٔ ایجنت‌ها: فقط نصب‌هایی با آدرس https روی این دامنه‌ها (با ویرگول، مثل example.com) عضو می‌شوند؛ خالی = دامنهٔ اصلی آدرس عمومی همین نصب (PUBLIC_URL). بعد از ری‌استارت اعمال می‌شود", live: false },
  { key: "NETWORK_SEEDS", label: "نصب‌هایی که این نصب در شروع به آن‌ها سلام می‌کند تا به شبکه بپیوندد (آدرس https، با ویرگول؛ خالی = هیچ‌کدام). بعد از ری‌استارت اعمال می‌شود", live: false },
  { key: "SIDE_CHAT", label: "چت کناری کنار گفتگوهای شما (پیش‌فرض روشن)", options: ["on", "off"], live: true },
  { key: "ENTER_KEY", label: "کلید ارسال پیام در کادر: enter = اینتر می‌فرستد و شیفت+اینتر خط بعد (پیش‌فرض)؛ shiftEnter = شیفت+اینتر می‌فرستد و اینتر می‌رود خط بعد. روی گوشی لمسی همیشه اینتر خط بعد است", options: ["enter", "shiftEnter"], live: true },
  { key: "NEXT_STEP_RETURNS", label: "پیشنهادِ پیامِ بعدی وقتی جعبهٔ پیام خالی شد دوباره نشان داده شود (مثل Claude Code؛ پیش‌فرض خاموش: با تایپ کنار می‌رود)", options: ["off", "on"], live: true },
  { key: "CLAUDE_CODE", label: "Claude Code کامل در گفتگوهای خود شما: ترمینال (Bash)، تنظیمات، مهارت‌ها و MCPهای شخصی، کنار ابزارهای گریفین (فقط موتور Claude؛ گفتگوی همکاران هرگز؛ جاب‌ها فقط با گزینهٔ «جاب‌های خود شما»؛ پیش‌فرض روشن)", options: ["on", "off"], live: true },
  { key: "LIMIT_RESET_OFFER", label: "گفتگویی که منتظر بازشدن سقف Claude است، اگر حسابش ریست رایگان دارد، کنار «ادامهٔ خودکار» دکمهٔ «ادامه با ریست» نشان دهد (مثل /limit-reset در Claude Code؛ پیش‌فرض خاموش)", options: ["off", "on"], live: true },
  { key: "CLAUDE_FABLE", label: "مدل Fable در فهرست مدل‌های Claude، بعد از Opus (اگر طرح Claude شما Fable دارد؛ پیش‌فرض خاموش)", options: ["off", "on"], live: true },
  { key: "CLAUDE_HOST", label: "Claude Code کامل کجا اجرا شود: off = داخل کانتینر گریفین (پیش‌فرض)؛ owner = گفتگوهای خود شما روی خود سرور با کاربر شما (کلید SSH، kubectl، gh، git، مهارت‌ها، CLAUDE.md و حافظهٔ شما، مثل Claude دسکتاپ)؛ owner+jobs = جاب‌های خود شما هم. بخش‌های دیگر (همکاران، ایجنت همکاران، اتاق عملیات، میز تلگرام) ترمینال ندارند و همیشه در کانتینر می‌مانند. فقط وقتی Claude Code کامل روشن است و سرور برای آن آماده شده (GRIFFIN_CLAUDE_HOST_TARGET)", options: ["off", "owner", "owner+jobs"], live: true },
  { key: "CLAUDE_BACKGROUND_TASKS", label: "کارهای پس‌زمینهٔ Claude Code (ترمینال یا ایجنتی که در پس‌زمینه اجرا شده) بعد از پایان پاسخ هم ادامه دهند؛ هر کدام در گفتگو با دکمهٔ توقف خودش دیده می‌شود و نتیجه‌اش به پیام بعدی می‌رسد؛ با بایگانی یا حذف گفتگو متوقف می‌شوند (فقط وقتی Claude Code کامل روشن است؛ برای چت‌های تازه یا بعد از ری‌استارت؛ پیش‌فرض روشن)", options: ["on", "off"], live: true },
  { key: "CLAUDE_STEER", label: "پیامی که وسط کار Claude Code می‌فرستید همان لحظه به همان پاسخ برسد، نه بعد از تمام شدنش (فقط وقتی Claude Code کامل و «کارهای پس‌زمینه» روشن‌اند؛ برای چت‌های تازه یا بعد از ری‌استارت؛ پیش‌فرض روشن)", options: ["on", "off"], live: true },
  { key: "STATE_GUARD", label: "با Claude Code کامل، ترمینال (Bash) و هر ابزار دیگر هم نتواند در انبار دانش و پوشهٔ داده (توکن مالک، کلید رمزها، پایگاه داده) بنویسد؛ خواندن آزاد است (پیش‌فرض خاموش؛ فقط وقتی Claude Code کامل روشن است)", options: ["on", "off"], live: true },
  { key: "TELEGRAM_INSTRUCTION_GUARD", label: "گفتگویی که از پیام تلگرامِ کس دیگری ساخته شده نتواند فایل‌های دستورالعمل شما را بنویسد (CLAUDE.md، تنظیمات، حافظه، مهارت‌ها، hookها، core.md)؛ Saved Messages و ربات خودتان آزادند (پیش‌فرض روشن؛ فقط وقتی Claude Code کامل روشن است)", options: ["on", "off"], live: true },
  { key: "RTK", label: "خروجی دستورهای فقط‌خواندنیِ git (status، log، diff، show) و grep/rg در ترمینال با rtk فشرده شود تا توکن کمتری مصرف شود. فقط در حالت‌های بدون پرسش (agent و auto)، فقط وقتی در تنظیمات Claude Code شما قاعدهٔ deny/ask برای Bash نیست، و برای جاب‌ها هرگز؛ کد خروج عوض نمی‌شود، اگر rtk نصب نباشد یا خطا بدهد خود دستور اجرا می‌شود، و مدل با RTK_DISABLED=1 جلوی دستور خروجی کامل می‌گیرد (پیش‌فرض روشن؛ فقط وقتی Claude Code کامل روشن است؛ در چت‌های باز هم همان لحظه اعمال می‌شود)", options: ["on", "off"], live: true },
  { key: "RTK_HOST", label: "rtk روی خود سرور (میزبان) هم نصب است: وقتی Claude Code روی میزبان اجرا می‌شود (CLAUDE_HOST) دستورها آنجا هم با rtk فشرده شوند. اول باید فایل rtk روی میزبان گذاشته شود (deploy/capsule/host-claude/README.md)؛ بدون آن دستور فشرده‌شده روی میزبان پیدا نمی‌شود (پیش‌فرض خاموش)", options: ["off", "on"], live: true },
  { key: "GIT_IDENTITY_GUARD", label: "ترمینال (Bash) نتواند نام و ایمیل کامیت را خودش انتخاب کند (git -c user.name، --author، GIT_AUTHOR_*)؛ کامیت با هویت گیتِ همان کسی ساخته می‌شود که پوش می‌کند (پیش‌فرض روشن؛ فقط وقتی Claude Code کامل روشن است)", options: ["on", "off"], live: true },
  { key: "PEER_BRIDGE_GUARD", label: "ایجنت ایجنتِ همکار را فقط از راه شبکهٔ ایجنت‌ها (network_ask) صدا بزند، نه از یک پل MCP دست‌ساز به /mcp او که جواب دیررسش هیچ‌وقت به چت برنمی‌گردد (پیش‌فرض روشن)", options: ["on", "off"], live: true },
  { key: "OWNER_CHAT_TOOLS", label: "ابزارهای چت‌به‌چت در گفتگوهای خود شما: فهرست و خواندن چت‌ها، پیام به چت دیگر (زنجیره تا دو قدم)، زنگ به گوشی (دقیقه‌ای یک بار)؛ همکاران و جاب‌ها هرگز؛ پیش‌فرض روشن", options: ["on", "off"], live: true },
  { key: "TELEGRAM_LEDGER", label: "دفتر ارسال تلگرام: هر پیامی که از حساب تلگرام شما فرستاده می‌شود با نام چتی که فرستاده ثبت شود، تا جواب طرف به همان چت برگردد؛ فقط گفتگوهای خود شما آن را می‌خوانند (پیش‌فرض روشن)", options: ["on", "off"], live: true },
  { key: "PLAN_APPROVAL", label: "حالت برنامه در گفتگوهای خود شما (Claude): برنامه با کارت سؤال به شما (و تلگرام) می‌رسد و با «Approve plan» یا تایپ دقیق «برو / تأیید / مرج کن / go / approve» گفتگو به حالت اجرا می‌رود؛ برای گفتگوی تازه یا بعد از راه‌اندازی دوباره اعمال می‌شود؛ پیش‌فرض روشن", options: ["on", "off"], live: true },
  { key: "TELEGRAM_TRIAGE", label: "پیش از هر اجرای پیام همکار در تلگرام، مدل کوچک نصب یک خط می‌گوید «کار است یا گپ»؛ گپ، سلام، شوخی و گیف اجرای کامل نمی‌گیرند و فقط در گزارش تلگرام ثبت می‌شوند (پیش‌فرض روشن)", options: ["on", "off"], live: true },
  { key: "TELEGRAM_FILES", label: "فایل‌ها و نمودارهای یک پاسخ هم به تلگرام و بله فرستاده شوند؛ off = فقط متن پاسخ (پیش‌فرض روشن)", options: ["on", "off"], live: true },
  { key: "COMPACT_EVENTS", label: "یکی کردن تکه‌های پاسخ‌های قدیمی در پایگاه داده (یک بار، در پس‌زمینه و فقط وقتی کاری در جریان نیست): باز شدن گفتگوهای بزرگ سریع‌تر می‌شود و آنچه هر گفتگو نشان می‌دهد عوض نمی‌شود؛ ردیف‌های ذخیره‌شده بازنویسی می‌شوند (پیش‌فرض خاموش)", options: ["off", "on"], live: true },
  { key: "ARCHIVE_DB", label: "گفتگوهایی که ۷ روز (ARCHIVE_COLD_DAYS) نه پیامی داشته‌اند نه کسی بازشان کرده، در یک فایل پایگاه دادهٔ جدا نگه داشته شوند تا فایل اصلی کوچک و سریع بماند؛ گفتگویی که باز شود یا پیام بگیرد همان لحظه برمی‌گردد (جابه‌جایی کم‌کم در پس‌زمینه، بیشتر شب‌ها؛ چیزی پاک نمی‌شود). off = جابه‌جایی تازه نه و هر چه در فایل بایگانی است کم‌کم برمی‌گردد (پیش‌فرض روشن)", options: ["on", "off"], live: true },
  { key: "CHAT_SEARCH_MESSAGES", label: "جستجوی کنار صفحه متن پیام‌ها و پاسخ‌ها را هم بگردد، نه فقط عنوان گفتگو (پیش‌فرض خاموش)", options: ["off", "on"], live: true },
  { key: "TELEGRAM_DM_MODE", label: "پیام خصوصی همکاران در تلگرام: assistant = دستیار شما به جای شما جواب می‌دهد (چت مادر هر نفر؛ پیش‌فرض)؛ inbox = صندوق: هر پیام به یک چت «Telegram inbox» می‌رود که جواب را به همان چتی که پیام را فرستاده بود برمی‌گرداند یا موضوع تازه را به‌صورت پیشنهاد چت نشان می‌دهد؛ بدون شما چیزی برای همکار فرستاده نمی‌شود. دفتر ارسال در این حالت خودبه‌خود روشن است.", options: ["assistant", "inbox"], live: true },
  { key: "TEAM_PROVIDER", label: "رشته‌های همکاران: حساب موتور", kind: "account", live: true },
  { key: "TEAM_MODEL", label: "رشته‌های همکاران: مدل", live: true },
  { key: "TEAM_EFFORT", label: "رشته‌های همکاران: میزان فکر", options: ["", "low", "medium", "high", "xhigh", "max"], live: true },
  { key: "PEER_PROVIDER", label: "ایجنت‌های همکاران روی شبکه: حساب موتور (خالی = مثل پروفایل ایجنت)", kind: "account", live: true },
  { key: "PEER_MODEL", label: "ایجنت‌های همکاران روی شبکه: مدل شروع", live: true },
  { key: "PEER_EFFORT", label: "ایجنت‌های همکاران روی شبکه: میزان فکر", options: ["", "low", "medium", "high", "xhigh", "max"], live: true },
  { key: "UPGRADE_MODEL", label: "مدل قوی‌تری که گفتگوی همکار (تلگرام یا ایجنتش) اگر پیام واقعاً کار بود خودش به آن می‌رود — همان نوبت و همان session؛ پیام بعدی دوباره با مدل شروع (مثلاً opus؛ خالی = خاموش، فقط حساب‌های Claude)", live: true },
  { key: "UPGRADE_EFFORT", label: "میزان فکر بعد از ارتقا (خالی = پیش‌فرض مدل)", options: ["", "low", "medium", "high", "xhigh", "max"], live: true },
  { key: "TEAM_SUB_PROVIDER", label: "زیرکارهای رشتهٔ همکار: حساب موتور", kind: "account", live: true },
  { key: "TEAM_SUB_MODEL", label: "زیرکارهای رشتهٔ همکار: مدل", live: true },
  { key: "GLM_FALLBACK_MODEL", label: "مدل جایگزین Claude وقتی موتور OpenAI-compatible پر شد", live: true },
  { key: "TITLE_MODEL", label: "مدل ساختن عنوان چت", live: true },
  { key: "BACKUP_HOUR", label: "بکاپ خودکار گفتگوها (کل پایگاه داده) هر شب چه ساعتی به وقت تهران (۰ تا ۲۳؛ پیش‌فرض ۵؛ off = خاموش)", live: true },
  { key: "BACKUP_KEEP", label: "تعداد بکاپ‌های آخر که نگه داشته می‌شود (پیش‌فرض ۸؛ جدا از آن، آخرین بکاپ هر روز تا ۷ روز می‌ماند)", live: true },
  { key: "BACKUP_DIR", label: "پوشهٔ بکاپ‌ها (پیش‌فرض backups داخل پوشهٔ داده؛ برای امنیت بیشتر یک دیسک یا mount دیگر بدهید)", live: true },
  { key: "BACKUP_S3_URL", label: "بکاپ بیرون از سرور: آدرس باکت S3 شما و یک پوشه، مثل https://s3.example.com/<باکت>/griffin-backup. با سه سکرت backup/s3-access-key، backup/s3-secret-key و backup/password (رمز restic؛ یک نسخه‌اش را بیرون از این سرور هم نگه دارید) هر بکاپ رمزشده آن‌جا هم می‌رود؛ خالی = خاموش", live: true },
  { key: "CHAT_IDLE_DAYS", label: "بایگانی خودکار گفتگوی بی‌کار روی ریپو بعد از این چند روز (۰ = هرگز؛ پیش‌فرض ۳؛ بعد از ری‌استارت)", live: false },
  { key: "GIT_NAME", label: "نام شما برای کامیت‌ها (با GIT_EMAIL)؛ خالی = کامیت‌ها با نام دستیار", live: true },
  { key: "GIT_EMAIL", label: "ایمیل شما برای کامیت‌ها (با GIT_NAME)", live: true },
  { key: "GIT_BRANCH_PREFIX", label: "پیشوند شاخهٔ چت‌های تازه، مثلاً alex → alex/<id>؛ خالی = نام دستیار", live: true },
  { key: "DEFAULT_REPO", label: "ریپوی پیش‌فرض چت تازه", live: true },
  { key: "PEER_SELF_SERVE", label: "راهنمای «خودت انجام بده» برای ایجنت همکاران ({user} = شناسهٔ همکار)", multiline: true, live: true },
  { key: "KNOWLEDGE_AUTO_APPROVE", label: "دانش خودکار: هر یادداشتی که ایجنت می‌نویسد (در هر گفتگو، حتی گفتگوی همکاران) بی‌سؤال ذخیره و تأیید می‌شود و به گفتگوهای بعدی می‌رسد؛ یادداشت‌های در انتظار هم تأیید می‌شوند و در «دانش» فقط حذف می‌ماند (پیش‌فرض روشن)", options: ["on", "off"], live: true },
  { key: "WEB_SEARCH", label: "جستجوی وب و خواندن صفحه برای همهٔ موتورها (ابزارهای web_search و web_fetch؛ پیش‌فرض روشن). نتیجهٔ وب «حرف دیگران» حساب می‌شود و با آن نمی‌شود دانش را خودکار تأیید کرد", options: ["on", "off"], live: true },
  { key: "WEB_SEARCH_URL", label: "آدرس SearXNG خودتان برای جستجو، مثل https://searx.example.com/search (خالی = DuckDuckGo بدون کلید)", live: true },
  { key: "MODULES", label: "ماژول‌های روشن این نصب (پوشهٔ modules/): بخش‌های گریفین (تلگرام، جاب، حادثه‌ها، ایجنت‌های همکاران، میز کار) و بخش‌هایی مثل «مرج ریکوئست‌ها» هرکدام یک ماژول‌اند. خالی = پیش‌فرض محصول؛ all = همه؛ «a,b» = دقیقاً همین‌ها؛ «default,-jobs,+tickets» = پیش‌فرض، بدون جاب، با تیکت. بعد از ری‌استارت اعمال می‌شود", live: false },
  { key: "PREVIEW", label: "پیش‌نمایش زندهٔ اپ‌ها در چت: ایجنت کد یا اپ را در سندباکس اجرا می‌کند و صفحه‌اش را همان‌جا نشان می‌دهد (ابزارهای preview_*؛ پیش‌فرض روشن)", options: ["on", "off"], live: true },
  { key: "PREVIEW_RUNNER", label: "پیش‌نمایش‌ها کجا اجرا شوند: auto = سندباکس، مگر نصب روی هاست باشد و سندباکس نداشته باشد (آن‌وقت روی خود ماشین با همان کاربر نصب)؛ sandbox = همیشه سندباکس؛ local = همیشه روی خود ماشین. بعد از ری‌استارت اعمال می‌شود", options: ["auto", "sandbox", "local"], live: false },
  { key: "PREVIEW_IDLE_HOURS", label: "پیش‌نمایش بعد از چند ساعت بی‌بازدید خاموش شود (پیش‌فرض ۲۴). بعد از ری‌استارت اعمال می‌شود", live: false },
  { key: "BROWSER", label: "مرورگر واقعی برای ایجنت‌ها: Chromium با Playwright در سندباکس، برای تست سایت‌ها و کار با پنل‌هایی که API ندارند (ابزارهای browser_*؛ پیش‌فرض روشن)", options: ["on", "off"], live: true },
  { key: "DESIGN_GATE", label: "دروازهٔ طراحی: نوبتی که فایل رابط کاربری (jsx/tsx/vue/svelte/css/html) را عوض کرد تمام نمی‌شود تا design_check بدون FAIL و بعد design_critique (بازبین مستقل) اجرا شود؛ حداکثر سه دور در هر پیام شما و بعد گزارش صادقانهٔ مشکلات باز (پیش‌فرض روشن)", options: ["on", "off"], live: true },
  { key: "LIVE_BROWSER", label: "مرورگر زندهٔ سرور: چت‌های خود شما به‌جای مرورگر بی‌صفحه یک Chrome مشترک با صفحه‌نمایش در سندباکس دارند که از «مرورگر سرور» زنده می‌بینید و با آن کار می‌کنید؛ لاگین‌هایش می‌ماند. چت همکاران جدا می‌ماند (پیش‌فرض خاموش)", options: ["off", "on"], live: true },
  { key: "LIVE_BROWSER_PROXY", label: "پراکسی مرورگر زنده برای سایت‌های فیلترشده، مثل http://host:port یا socks5://host:port (خالی = مستقیم با IP سرور)", live: true },
  { key: "LIVE_BROWSER_SIZE", label: "اندازهٔ صفحهٔ مرورگر زنده، مثل 1440x900", live: true },
  { key: "PREVIEW_HOST", label: "نام میزبانِ جدا برای پیش‌نمایش‌ها (باید به همین سرور برسد و با PUBLIC_URL فرق کند). preview.example.com = یک میزبانِ جدا؛ صفحه مبدأ خودش را دارد و اپ‌هایی با آدرس‌های /assets/… درست کار می‌کنند (در Chrome؛ Safari کوکی درون‌قاب را نمی‌پذیرد). *.preview.example.com = برای هر پیش‌نمایش یک زیردامنه (نیاز به DNS و گواهی wildcard)، بهترین حالت. خالی = پیش‌نمایش روی همان میزبان و در قفص (sandbox)، فقط برای صفحه‌هایی با آدرس نسبی", live: true },
  { key: "SETTINGS_NUDGES", label: "پیشنهاد تنظیم از روی کار شما: اگر این هفته چند بار به سقف خوردید، پیام را زود فرستادید یا پیامتان تا پایان کار در صف ماند، هفته‌ای حداکثر یک کارت در فهرست کناری تنظیم مربوط را پیشنهاد می‌کند؛ فقط با کلیک شما اعمال می‌شود (پیش‌فرض خاموش)", options: ["off", "on"], live: true },
  { key: "STT_BASE_URL", label: "تبدیل صدا به متن: آدرس سرویس", live: true },
  { key: "STT_MODEL", label: "تبدیل صدا به متن: مدل", live: true },
  { key: "STT_LANGUAGE", label: "تبدیل صدا به متن: زبان", live: true },
  { key: "STT_PROXY_URL", label: "تبدیل صدا به متن: پراکسی خروجی (خالی = پیش‌فرض سیستم؛ direct = مستقیم؛ یا آدرس http/socks5)", live: true },
  { key: "STT_SOURCE", label: "تبدیل صدا به متن: منبع کلید (custom یا engine:<id> برای استفاده از کلید موتور موجود)", live: true },
  { key: "TELEGRAM_VOICE_STT", label: "تبدیل خودکار ویس‌های تلگرام به متن: watched = همکاران فعال (پیش‌فرض)؛ dms = همهٔ پیام‌های خصوصی؛ all = همه + ویس‌های خروجی شما؛ off = خاموش", options: ["watched", "dms", "all", "off"], live: true },
  { key: "TELEGRAM_BOT_VOICE_STT", label: "تبدیل خودکار ویس‌ها در ربات تلگرام و بله (پیش‌فرض روشن)", options: ["on", "off"], live: true },
  { key: "ORCHESTRATOR", label: "حالت ارکستریتور و زیرایجنت‌های موازی سطح‌بندی‌شده (run_workers با مدل‌های سبک برای جمع‌آوری داده؛ پیش‌فرض روشن)", options: ["on", "off"], live: true },
  { key: "AGY_ORCH_PLANNER", label: "Antigravity، مدل «Orchestrator»: مدل برنامه‌ریز (Planner)، مثلاً gemini-4-neon (خالی = پیش‌فرض خود agy). فهرست مدل‌ها با «agy models»؛ بعد از تغییر، اتصال Antigravity با نخستین پیام تازه می‌شود", live: true },
  { key: "AGY_ORCH_PLANNER_EFFORT", label: "Antigravity، Orchestrator: سطح تلاش Planner (خالی = پیش‌فرض agy)", options: ["", "low", "medium", "high", "xhigh"], live: true },
  { key: "AGY_ORCH_EXECUTOR", label: "Antigravity، مدل «Orchestrator»: مدل اجراکننده (Executor)، مثلاً gemini-helium (خالی = پیش‌فرض خود agy)", live: true },
  { key: "AGY_ORCH_EXECUTOR_EFFORT", label: "Antigravity، Orchestrator: سطح تلاش Executor (خالی = پیش‌فرض agy)", options: ["", "low", "medium", "high", "xhigh"], live: true },
  { key: "WORKER_MODELS", label: "مدل‌های پیشنهادی کارگران موازی (هر خط یا با ویرگول: account:model؛ خالی = انتخاب خودکار از موتورهای سبک نصب)", live: true },
  { key: "SUBAGENT_MODEL", label: "مدل پیش‌فرض ساب‌ایجنت‌های داخلی Claude (پیش‌فرض haiku تا Opus/Sonnet کارهای جست‌وجو و جمع‌آوری را به مدل سبک و سریع بسپارند؛ off = هم‌مدل با والد)", live: true },
];
// i18n-dynamic-end
const KEYS = new Set(CONFIG_SCHEMA.map((c) => c.key));
// Old values a setting still accepts, mapped to today's (TELEGRAM_DM_MODE's assistant mode had another name).
const LEGACY_VALUES = { TELEGRAM_DM_MODE: { iris: "assistant" } }; // leak-check: allow (stored by older installs)
/** A stored or submitted value under its current name. */
export const currentValue = (key, value) => LEGACY_VALUES[key]?.[value] ?? value;

/**
 * How this install is used (owner's plan 2026-12-06): «personal» = غیرمتمرکز, one person's own Griffin
 * (the default, how every install ran so far); «central» = متمرکز, one Griffin hosting several people,
 * each with an assistant of their own. The mode only says how the install is meant to be used — it
 * never turns the agents' network or a tool off; later steps (per-user identity, engines, messengers,
 * the network card) read it.
 */
export const INSTALL_MODES = ["personal", "central"];
export function installMode() {
  return genv("INSTALL_MODE", "") === "central" ? "central" : "personal";
}

export function createConfig({ store }) {
  let cache = null;
  const read = () => {
    if (!cache) {
      try {
        cache = JSON.parse(store.getKv("config") || "{}") || {};
      } catch {
        cache = {};
      }
    }
    return cache;
  };
  setConfigOverrides(read);

  return {
    view() {
      const saved = read();
      return CONFIG_SCHEMA.map((c) => {
        const own = saved[c.key];
        return { ...c, label: tr(c.label), value: currentValue(c.key, own ?? ""), effective: currentValue(c.key, genv(c.key, "") || ""), fromEnv: own === undefined && Boolean(genv(c.key, "")) };
      });
    },
    set(patch) {
      const next = { ...read() };
      const changed = [];
      for (const [key, value] of Object.entries(patch || {})) {
        if (!KEYS.has(key)) throw new Error(`unknown setting ${key}`);
        const text = currentValue(key, value == null ? "" : String(value).trim().slice(0, 4000));
        const spec = CONFIG_SCHEMA.find((c) => c.key === key);
        if (text && spec.options && !spec.options.includes(text)) throw new Error(`${key} must be one of ${spec.options.filter(Boolean).join(", ")}`);
        if (text) next[key] = text;
        else delete next[key];
        changed.push(spec);
      }
      store.setKv("config", JSON.stringify(next));
      cache = next;
      return { restart: changed.some((c) => !c.live) };
    },
  };
}
