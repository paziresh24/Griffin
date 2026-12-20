// Builds the landing page into ../docs (GitHub Pages serves docs/ from main):
//   docs/index.html (English), docs/fa/index.html (Persian, RTL), docs/site.css, docs/media/shots/*, docs/media/fonts/*
// One template, two languages from src/content.mjs. No framework, no client bundle: the only script is
// the inline copy button and the GitHub star count. `npm run build` is all there is.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CMD, REPO, SITE, en, fa } from "./src/content.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const docs = join(here, "..", "docs");
const css = readFileSync(join(here, "src", "site.css"), "utf8");
const version = Buffer.from(String(css.length) + css.slice(-64)).toString("base64url").slice(0, 8);

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const num = (t, n) => (t.lang === "fa" ? String(n).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]) : String(n)).padStart(2, t.lang === "fa" ? "۰" : "0");
const ext = (href) => (/^https?:/.test(href) ? ' rel="noopener"' : "");

const MARK = `<svg class="mark" viewBox="0 0 64 64" width="28" height="28" aria-hidden="true"><rect width="64" height="64" rx="15" fill="#17100b"/><g stroke="#e8873a" stroke-width="2.3" stroke-linecap="round" opacity=".5"><path d="M32 26V16.6"/><path d="M36.9 35.1 46 40.4"/><path d="M27.1 35.1 18 40.4"/></g><circle cx="32" cy="32" r="8.6" fill="#ee9447"/><circle cx="32" cy="13" r="5.1" fill="#34d399"/><circle cx="49" cy="43" r="5.1" fill="#2dd4bf"/><circle cx="15" cy="43" r="5.1" fill="#f0a35a"/></svg>`;
const GH = `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>`;

function page(t) {
  const r = t.lang === "fa" ? "../" : "./"; // path from this page to docs/
  const shot = (name) => `${r}media/shots/${t.lang}-${name}.webp`;
  const head = `<!doctype html>
<html lang="${t.lang}" dir="${t.dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(t.title)}</title>
<meta name="description" content="${esc(t.description)}">
<link rel="canonical" href="${SITE}${t.path}">
<link rel="alternate" hreflang="en" href="${SITE}/">
<link rel="alternate" hreflang="fa" href="${SITE}/fa/">
<link rel="alternate" hreflang="x-default" href="${SITE}/">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Griffin">
<meta property="og:locale" content="${t.ogLocale}">
<meta property="og:title" content="${esc(t.title)}">
<meta property="og:description" content="${esc(t.description)}">
<meta property="og:url" content="${SITE}${t.path}">
<meta property="og:image" content="${SITE}/media/social-card.png">
<meta property="og:image:width" content="1280">
<meta property="og:image:height" content="640">
<meta property="og:image:alt" content="Griffin: your own team of AI agents, on your own server">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#0b0c0f">
<meta name="color-scheme" content="dark">
<link rel="icon" type="image/svg+xml" href="${r}media/griffin-mark.svg">
${t.lang === "fa" ? `<link rel="preload" href="${r}media/fonts/Vazirmatn-VF.woff2" as="font" type="font/woff2" crossorigin>\n` : ""}<link rel="stylesheet" href="${r}site.css?v=${version}">
<link rel="preload" as="image" href="${shot("chat")}" fetchpriority="high">
<script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org", "@type": "SoftwareApplication", name: "Griffin", applicationCategory: "DeveloperApplication",
    operatingSystem: "Linux", url: `${SITE}${t.path}`, inLanguage: t.lang, description: t.description, license: `${REPO}/blob/main/LICENSE`,
    codeRepository: REPO, offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  })}</script>
</head>`;

  const nav = `<a class="skip" href="#main">${t.skip}</a>
<header class="nav">
  <div class="wrap nav-in">
    <a class="brand" href="./" aria-label="Griffin">${MARK}<span>${t.lang === "fa" ? "گریفین" : "Griffin"}</span></a>
    <nav class="nav-links" aria-label="${t.lang === "fa" ? "بخش‌ها" : "Sections"}">${t.nav.map(([h, l]) => `<a href="${h}">${l}</a>`).join("")}</nav>
    <div class="nav-end">
      <a class="lang" href="${t.other.href}" hreflang="${t.other.lang}" lang="${t.other.lang}">${t.other.label}</a>
      <a class="btn btn-ghost btn-sm" href="${REPO}" rel="noopener">${GH}<span>${t.github}</span><span class="stars" data-stars hidden></span></a>
    </div>
  </div>
</header>`;

  const hero = `<section class="hero">
  <div class="wrap">
    <p class="eyebrow">${t.eyebrow}</p>
    <h1>${t.h1[0]} <span class="accent">${t.h1[1]}</span></h1>
    <p class="lead">${t.lead}</p>
    <div class="install" id="install">
      <p class="install-label">${t.installLabel}</p>
      <div class="cmd" dir="ltr"><span class="prompt" aria-hidden="true">$</span><code id="cmd">${esc(CMD)}</code><button type="button" class="copy" data-copy="cmd" data-done="${t.copied}">${t.copy}</button></div>
      <p class="install-note">${t.installNote}</p>
    </div>
    <div class="cta">
      <a class="btn btn-primary" href="#docs">${t.ctaDocs}</a>
      <a class="btn btn-ghost" href="${REPO}" rel="noopener">${GH}${t.ctaGithub}</a>
    </div>
  </div>
  <figure class="wrap shot hero-shot">
    <div class="frame"><div class="frame-bar" aria-hidden="true"><i></i><i></i><i></i><span dir="ltr">griffin.example.com</span></div>
      <img src="${shot("chat")}" width="2880" height="1800" alt="${esc(t.heroAlt)}" fetchpriority="high"></div>
    <figcaption>${t.heroCaption}</figcaption>
  </figure>
</section>`;

  const strip = `<section class="strip" aria-label="${esc(t.worksWith)}">
  <div class="wrap strip-in">
    <div><h2 class="strip-h">${t.worksWith}</h2><ul class="chips">${t.engines.map((e) => `<li>${e}</li>`).join("")}</ul></div>
    <div><h2 class="strip-h">${t.channelsLabel}</h2><ul class="chips">${t.channels.map((e) => `<li>${e}</li>`).join("")}</ul></div>
  </div>
</section>`;

  const how = `<section class="sec" id="how">
  <div class="wrap">
    <p class="kicker">${t.howKicker}</p><h2>${t.howTitle}</h2>
    <div class="how">
      <ol class="steps">${t.steps.map(([h, p], i) => `<li><span class="n" aria-hidden="true">${num(t, i + 1)}</span><div><h3>${h}</h3><p>${p}</p></div></li>`).join("")}</ol>
      <figure class="shot"><div class="frame"><img src="${shot("setup")}" width="2880" height="1800" alt="${esc(t.setupAlt)}" loading="lazy" decoding="async"></div></figure>
    </div>
  </div>
</section>`;

  const features = `<section class="sec" id="features">
  <div class="wrap">
    <p class="kicker">${t.featKicker}</p><h2>${t.featTitle}</h2>
    <ul class="grid">${t.features.map(([h, p]) => `<li class="card"><h3>${h}</h3><p>${p}</p></li>`).join("")}</ul>
    <p class="more">${t.more}</p>
  </div>
</section>`;

  const spots = `<section class="sec" aria-labelledby="spot-h">
  <div class="wrap">
    <p class="kicker">${t.spotKicker}</p><h2 id="spot-h">${t.spotTitle}</h2>
    ${t.spots.map(([k, h, p, alt]) => `<div class="spot spot-${k}">
      <div class="spot-copy"><h3>${h}</h3><p>${p}</p></div>
      <figure class="shot"><div class="frame${k === "phone" ? " phone" : ""}"><img src="${shot(k)}" ${{ phone: 'width="780" height="1688"', approve: 'width="2236" height="1040"', chart: 'width="2236" height="1440"' }[k]} alt="${esc(alt)}" loading="lazy" decoding="async"></div></figure>
    </div>`).join("\n    ")}
  </div>
</section>`;

  const security = `<section class="sec sec-alt" id="security">
  <div class="wrap">
    <p class="kicker">${t.secKicker}</p><h2>${t.secTitle}</h2>
    <ul class="grid grid-2">${t.sec.map(([h, p]) => `<li class="card"><h3>${h}</h3><p>${p}</p></li>`).join("")}</ul>
    <p class="more"><a href="${t.secLink[1]}" rel="noopener">${t.secLink[0]} ${t.dir === "rtl" ? "←" : "→"}</a></p>
  </div>
</section>`;

  const yes = (c) => (/^(Yes|بله|Built in|آماده)$/.test(c) ? ` class="yes"` : "");
  const compare = `<section class="sec" id="compare">
  <div class="wrap">
    <p class="kicker">${t.cmpKicker}</p><h2>${t.cmpTitle}</h2>
    <div class="table-wrap" tabindex="0" role="region" aria-label="${esc(t.cmpTitle)}"><table>
      <thead><tr>${t.cmpCols.map((c, i) => (i === 0 ? `<td></td>` : `<th scope="col"${i === 1 ? ' class="us"' : ""}>${c}</th>`)).join("")}</tr></thead>
      <tbody>${t.cmpRows.map((row) => `<tr><th scope="row">${row[0]}</th>${row.slice(1).map((c, i) => `<td${i === 0 ? ` class="us${yes(c) ? " yes" : ""}"` : ""}>${c}</td>`).join("")}</tr>`).join("")}</tbody>
    </table></div>
  </div>
</section>`;

  const docsSec = `<section class="sec sec-alt" id="docs">
  <div class="wrap">
    <p class="kicker">${t.docsKicker}</p><h2>${t.docsTitle}</h2>
    <ul class="grid grid-4">${t.docs.map(([h, p, href]) => `<li><a class="card link" href="${href}"${ext(href)}><h3>${h} <span aria-hidden="true">${t.dir === "rtl" ? "←" : "→"}</span></h3><p>${p}</p></a></li>`).join("")}</ul>
  </div>
</section>`;

  const license = `<section class="sec" id="license">
  <div class="wrap narrow">
    <p class="kicker">${t.licKicker}</p><h2>${t.licTitle}</h2>
    <p class="body">${t.licBody}</p>
  </div>
</section>`;

  const faq = `<section class="sec" id="faq">
  <div class="wrap narrow">
    <p class="kicker">${t.faqKicker}</p><h2>${t.faqTitle}</h2>
    <div class="faq">${t.faq.map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join("")}</div>
    <div class="install install-end">
      <p class="install-label">${t.installLabel}</p>
      <div class="cmd" dir="ltr"><span class="prompt" aria-hidden="true">$</span><code id="cmd2">${esc(CMD)}</code><button type="button" class="copy" data-copy="cmd2" data-done="${t.copied}">${t.copy}</button></div>
    </div>
  </div>
</section>`;

  const footer = `<footer class="foot">
  <div class="wrap foot-in">
    <div><a class="brand" href="./">${MARK}<span>${t.lang === "fa" ? "گریفین" : "Griffin"}</span></a><p>${t.footTag}</p></div>
    <nav aria-label="Footer">${t.foot.map(([l, h]) => `<a href="${h}"${ext(h)}>${l}</a>`).join("")}<a href="${t.other.href}" hreflang="${t.other.lang}" lang="${t.other.lang}">${t.other.label}</a></nav>
  </div>
  <p class="wrap legal">${t.footLegal}</p>
</footer>`;

  // Tiny progressive enhancement: copy buttons and the live star count. The page works without it.
  const script = `<script>
for (const b of document.querySelectorAll("[data-copy]")) { const l = b.textContent; b.onclick = async () => {
  try { await navigator.clipboard.writeText(document.getElementById(b.dataset.copy).textContent); b.textContent = b.dataset.done; }
  catch { getSelection().selectAllChildren(document.getElementById(b.dataset.copy)); }
  setTimeout(() => (b.textContent = l), 1600); }; }
fetch("https://api.github.com/repos/paziresh24/Griffin").then((r) => r.json()).then((d) => {
  if (typeof d.stargazers_count !== "number") return;
  for (const s of document.querySelectorAll("[data-stars]")) { s.textContent = "★ " + d.stargazers_count.toLocaleString(document.documentElement.lang); s.hidden = false; }
}).catch(() => {});
</script>`;

  return `${head}
<body>
${nav}
<main id="main">
${hero}
${strip}
${how}
${features}
${spots}
${security}
${compare}
${docsSec}
${license}
${faq}
</main>
${footer}
${script}
</body>
</html>
`;
}

mkdirSync(join(docs, "fa"), { recursive: true });
mkdirSync(join(docs, "media", "shots"), { recursive: true });
mkdirSync(join(docs, "media", "fonts"), { recursive: true });
writeFileSync(join(docs, "index.html"), page(en));
writeFileSync(join(docs, "fa", "index.html"), page(fa));
writeFileSync(join(docs, "site.css"), css);
for (const dir of ["shots", "fonts"]) {
  for (const f of readdirSync(join(here, "src", dir))) copyFileSync(join(here, "src", dir, f), join(docs, "media", dir, f));
}
console.log("built docs/index.html, docs/fa/index.html, docs/site.css");
