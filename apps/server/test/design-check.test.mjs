import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { checkSnapshot, contrastRatio, designCheckTool, lintSource, parseColor, parseTokens, reportMarkdown, requestAllowed, resolveTarget } from "../src/design-check.mjs";

// design_check's rules are pure: they read what the page script measured (boxes and computed styles),
// so they are tested here on synthetic snapshots, without a browser.
const el = (over = {}) => ({ sel: "div.x", tag: "DIV", x: 0, y: 0, w: 100, h: 40, text: "", inter: false, inline: false, clip: false, sw: 0, cw: 0, ox: "visible", to: "clip", color: "rgb(0, 0, 0)", bg: ["rgb(255, 255, 255)"], bgImage: false, ownBg: null, bc: null, fs: 16, fw: 400, ta: "start", br: "0px", primary: false, protect: false, region: null, covered: null, ...over });
const snap = (elements, over = {}) => ({ viewport: { width: 1440, height: 900 }, doc: { scrollWidth: 1440, dir: "ltr" }, elements, ...over });
const rules = (findings) => findings.map((f) => `${f.severity} ${f.rule}`);

test("colours: parse and WCAG contrast", () => {
  assert.deepEqual(parseColor("#fff"), [255, 255, 255, 1]);
  assert.deepEqual(parseColor("rgba(0, 0, 0, 0.5)"), [0, 0, 0, 0.5]);
  assert.equal(parseColor("oklch(0.5 0.1 200)"), null);
  assert.equal(Math.round(contrastRatio("rgb(0, 0, 0)", ["rgb(255, 255, 255)"])), 21);
  assert.equal(contrastRatio("rgb(119, 119, 119)", ["rgb(255, 255, 255)"]).toFixed(2), "4.48");
  // A translucent layer over the white canvas.
  assert.ok(contrastRatio("rgb(255, 255, 255)", ["rgba(0, 0, 0, 0.2)"]) < 2);
});

test("checkSnapshot: a page wider than the viewport names what sticks out, not what an ancestor clips", () => {
  const f = checkSnapshot(snap([el({ sel: "div.wide", w: 1600 }), el({ sel: "div.clipped", w: 2000, clip: true })], { doc: { scrollWidth: 1600 } }));
  assert.deepEqual(rules(f), ["FAIL horizontal-overflow"]);
  assert.equal(f[0].selector, "div.wide");
  assert.equal(f[0].viewport, "1440x900");
  assert.deepEqual(checkSnapshot(snap([el({ w: 2000, clip: true })])), []);
});

test("checkSnapshot: clipped text is a FAIL, an ellipsis a WARN, a scroller nothing", () => {
  assert.deepEqual(rules(checkSnapshot(snap([el({ text: "دکمهٔ خیلی بلند", sw: 180, cw: 100 })]))), ["FAIL clipped-text"]);
  assert.deepEqual(rules(checkSnapshot(snap([el({ text: "long", sw: 180, cw: 100, to: "ellipsis" })]))), ["WARN clipped-text"]);
  assert.deepEqual(checkSnapshot(snap([el({ text: "code", sw: 900, cw: 100, ox: "auto" })])), []);
  assert.deepEqual(checkSnapshot(snap([el({ tag: "INPUT", text: "v", sw: 900, cw: 100 })])), []);
});

test("checkSnapshot: covered controls and tap targets on phones only", () => {
  assert.deepEqual(rules(checkSnapshot(snap([el({ inter: true, covered: "div.overlay" })]))), ["FAIL covered-control"]);
  const phone = (e) => checkSnapshot({ ...snap([e]), viewport: { width: 375, height: 812 }, doc: { scrollWidth: 375 } });
  assert.deepEqual(rules(phone(el({ inter: true, w: 20, h: 20 }))), ["FAIL tap-target"]);
  assert.deepEqual(rules(phone(el({ inter: true, w: 120, h: 32 }))), ["WARN tap-target"]);
  assert.deepEqual(phone(el({ inter: true, w: 120, h: 48 })), []);
  assert.deepEqual(phone(el({ inter: true, inline: true, w: 30, h: 16 })), [], "a link inside running text");
  assert.deepEqual(checkSnapshot(snap([el({ inter: true, w: 20, h: 20 })])), [], "desktop");
});

test("checkSnapshot: contrast FAIL, large text at 3:1, INFO over an image", () => {
  assert.deepEqual(rules(checkSnapshot(snap([el({ text: "light grey", color: "rgb(170, 170, 170)" })]))), ["FAIL contrast"]);
  assert.deepEqual(checkSnapshot(snap([el({ text: "big title", color: "rgb(140, 140, 140)", fs: 28 })])), []);
  assert.deepEqual(rules(checkSnapshot(snap([el({ text: "hero", color: "rgb(255, 255, 255)", bgImage: true, bg: [] })]))), ["INFO contrast-unknown"]);
});

test("checkSnapshot: two primary buttons in one region, console and page errors", () => {
  const two = [el({ sel: "button.a", primary: true, region: "form.f" }), el({ sel: "button.b", primary: true, region: "form.f" }), el({ sel: "button.c", primary: true, region: "header" })];
  assert.deepEqual(rules(checkSnapshot(snap(two), { selectors: { primary: [".btn-primary"] } })), ["WARN primary-actions"]);
  assert.deepEqual(checkSnapshot(snap(two)), [], "no primary selector given: not checked");
  assert.deepEqual(rules(checkSnapshot(snap([], { console: ["boom"], pageErrors: ["ReferenceError: x"] }))), ["FAIL console-error", "FAIL page-error"]);
  // Errors on a page some of whose requests design_check refused may be its own doing: WARN, and said why.
  const refused = checkSnapshot(snap([], { console: ["Failed to fetch"], blocked: ["http://10.0.0.5/api"] }));
  assert.deepEqual(rules(refused), ["WARN console-error"]);
  assert.match(refused[0].detail, /refused 1 of this page's requests/);
});

test("checkSnapshot: colours, radii and font sizes outside the tokens", () => {
  const tokens = { colors: ["rgb(0, 0, 0)", "rgb(255, 255, 255)", "rgb(37, 99, 235)"], radii: ["8px"], fontSizes: ["16px", "24px"] };
  const f = checkSnapshot(snap([el({ text: "ok", color: "rgb(0, 0, 0)", br: "8px" }), el({ text: "off", color: "rgb(1, 2, 3)", br: "7px", fs: 15 }), el({ text: "tint", color: "rgba(37, 99, 235, 0.5)", bg: ["rgb(37, 99, 235)"] })], { tokens }));
  const details = f.filter((x) => x.rule === "off-token").map((x) => x.detail);
  assert.ok(details.some((d) => /colour rgb\(1, 2, 3\)/.test(d)));
  assert.ok(details.some((d) => /radius 7px/.test(d)));
  assert.ok(details.some((d) => /font-size 15px/.test(d)));
  assert.ok(!details.some((d) => /37, 99, 235/.test(d)), "a token colour with alpha is still the token");
});

test("checkSnapshot: RTL hygiene only when the page is or should be rtl", () => {
  const rtl = snap([el({ sel: "p.a", text: "متن ۲۰ با 20 تومان", ta: "left" })], { doc: { scrollWidth: 1440, dir: "ltr" }, physical: [{ selector: ".card", props: ["margin-left"], count: 3 }] });
  assert.deepEqual(rules(checkSnapshot(rtl, { dir: "rtl" })).sort(), ["INFO latin-digits", "WARN rtl-direction", "WARN rtl-physical", "WARN rtl-physical"]);
  assert.deepEqual(checkSnapshot(rtl, { dir: "ltr" }).filter((f) => f.rule.startsWith("rtl")), []);
  assert.equal(checkSnapshot({ ...rtl, doc: { scrollWidth: 1440, dir: "rtl" } }).filter((f) => f.rule === "rtl-physical").length, 2, "auto follows the page");
});

test("parseTokens: CSS custom properties and JSON (W3C $value too)", () => {
  const css = parseTokens(":root{--color-primary:#2563eb;--bg: rgb(255 255 255);--radius-md: 8px;--font-size-lg: 1.25rem;--space-4: 16px}");
  assert.deepEqual(css, { colors: ["#2563eb", "rgb(255 255 255)"], radii: ["8px"], fontSizes: ["1.25rem"] });
  const json = parseTokens(JSON.stringify({ color: { brand: { $value: "#ff0000", $type: "color" } }, radius: { sm: "4px" }, fontSize: { body: "16px" } }), "tokens.json");
  assert.deepEqual(json, { colors: ["#ff0000"], radii: ["4px"], fontSizes: ["16px"] });
});

test("lintSource: raw colours, physical utilities, inline SVG, hand-rolled dialogs, keyframes", () => {
  const src = [
    'export function Card() {',
    '  return <div className="ml-4 pr-2 text-left md:mr-3 ms-2" style={{ color: "#ff0000" }}>',
    '    <svg viewBox="0 0 24 24"><path d="M0 0" /></svg>',
    '    <div role="dialog" aria-modal="true">x</div>',
    '  </div>;',
    '}',
    'const css = `@keyframes spin { to { transform: rotate(1turn) } }`;',
  ].join("\n");
  const f = lintSource("/w/src/components/Card.tsx", src, { deps: ["react", "lucide-react", "@radix-ui/react-dialog", "motion"] });
  const by = (rule) => f.filter((x) => x.rule === rule);
  assert.equal(by("raw-colour").length, 1);
  assert.deepEqual(by("physical-utility").map((x) => x.detail.split(" ")[0]), ["ml-4", "pr-2", "text-left", "md:mr-3"]);
  assert.equal(by("inline-svg-icon").length, 1);
  assert.equal(by("hand-rolled-overlay").length, 1);
  assert.equal(by("raw-keyframes").length, 1);
  // Without those packages, only the always-on rules; a theme file may hold raw colours.
  assert.deepEqual([...new Set(lintSource("/w/src/components/Card.tsx", src).map((x) => x.rule))].sort(), ["physical-utility", "raw-colour"]);
  assert.equal(lintSource("/w/src/theme.tsx", 'export const c = "#ff0000";').length, 0);
  assert.equal(lintSource("/w/src/components/ui/dialog.tsx", '<div role="dialog">', { deps: ["@radix-ui/react-dialog"] }).length, 0);
});

test("reportMarkdown: the first line is what the design gate reads", () => {
  const md = reportMarkdown({ target: "http://x", findings: [{ severity: "FAIL", rule: "contrast", viewport: "375x812", theme: "dark", selector: "p", detail: "2:1" }] });
  assert.match(md.split("\n")[0], /^design_check: 1 FAIL, 0 WARN, 0 INFO — http:\/\/x$/);
  assert.match(md, /Fix every FAIL/);
});

test("resolveTarget: URLs, and .html files inside the workspace only", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "griffin-dc-")));
  fs.writeFileSync(path.join(root, "a.html"), "<p>x</p>");
  fs.writeFileSync(path.join(root, "a.txt"), "x");
  assert.equal(resolveTarget("http://localhost:5173/x", [root]).href, "http://localhost:5173/x");
  assert.equal(resolveTarget(path.join(root, "a.html"), [root]).protocol, "file:");
  assert.throws(() => resolveTarget("/etc/hostname", [root]), /outside the workspace|no such file/i);
  assert.throws(() => resolveTarget(path.join(root, "a.txt"), [root]), /must be \.html/);
  assert.throws(() => resolveTarget("a.html", [root]), /absolute path/);
});

test("requestAllowed: the in-app browser's guard", async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "griffin-ra-")));
  fs.mkdirSync(path.join(root, "site"));
  fs.writeFileSync(path.join(root, "site", "a.css"), "");
  fs.mkdirSync(`${root}-evil`);
  fs.writeFileSync(`${root}-evil/x.css`, "");
  fs.symlinkSync("/etc/hostname", path.join(root, "site", "link.css"));
  const lookup = async (host) => [{ address: host === "public.example" ? "93.184.216.34" : "10.0.0.7" }];
  const ok = (href, target = "http://localhost:5173/") => requestAllowed(href, { target: new URL(target), roots: [root], lookup });
  assert.equal(await ok("data:image/png;base64,xx"), true);
  assert.equal(await ok(`file://${root}/site/a.css`), true);
  assert.equal(await ok(`file://${root}-evil/x.css`), false, "a sibling folder with the same prefix");
  assert.equal(await ok(`file://${root}/site/link.css`), false, "a symlink out of the roots");
  assert.equal(await ok("http://localhost:8000/api"), true, "the owner's dev server, another port");
  assert.equal(await ok("ws://localhost:5173/hmr"), true);
  assert.equal(await ok("http://127.0.0.1:8000/"), false, "another private host");
  assert.equal(await ok("http://169.254.169.254/latest/meta-data/"), false);
  assert.equal(await ok("http://internal.example/"), false, "a name that resolves to a private address");
  assert.equal(await ok("https://public.example/font.woff2"), true);
  assert.equal(await ok("ftp://public.example/"), false);
});

// A fake sandbox daemon: records what design_check asked and answers with one measured page per combo.
function fakeSandbox() {
  const calls = [];
  const call = async (body) => {
    calls.push(body);
    if (body.action === "design-open") return { snaps: body.combos.map((c) => ({ viewport: { width: c.width, height: c.height }, doc: { scrollWidth: c.width, dir: "ltr" }, elements: [el({ sel: "p.x", text: "hi" })] })) };
    if (body.action === "design-shoot") return { shots: body.marks.map(() => Buffer.from("ffd8ffe0", "hex").toString("base64")) };
    return {};
  };
  return { call, calls };
}
const parse = (out) => JSON.parse(out.content[0].text);

test("design_check tool: sandbox runs, file targets, member URLs, lint outside the roots", async () => {
  const store = openStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "griffin-dct-")), "db.sqlite"));
  const chat = store.createChat({ title: "t" });
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "griffin-dct-")));
  const repos = path.join(base, "repos");
  const home = path.join(base, "home");
  fs.mkdirSync(path.join(repos, "_wt", "tree1", "web"), { recursive: true });
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(repos, "_wt", "tree1", "web", "index.html"), "<p>x</p>");
  fs.writeFileSync(path.join(home, "mock.html"), "<p>inline me</p>");
  const out = path.join(base, "out");
  const { call, calls } = fakeSandbox();
  const tool = (opts = {}) => designCheckTool({ store, chatId: chat.id, roots: () => [repos, home], outRoot: out, sandbox: call, sandboxRoots: [repos], lookup: async () => [{ address: "10.0.0.9" }], ...opts });

  const inRepo = parse(await tool().execute({ target: path.join(repos, "_wt", "tree1", "web", "index.html"), viewports: ["375x812"], themes: ["light"] }));
  assert.match(inRepo.report, /^design_check: 0 FAIL/);
  const open1 = calls.find((c) => c.action === "design-open");
  assert.match(open1.url, /^file:\/\//);
  assert.equal(open1.fileRoot, path.join(repos, "_wt", "tree1"), "file:// only inside the target's own tree");
  assert.match(open1.collect, /^function collect/);
  assert.equal(inRepo.screenshots.length, 1);
  assert.match(inRepo.screenshots[0].path, /\.jpg$/);

  calls.length = 0;
  await tool().execute({ target: path.join(home, "mock.html"), viewports: ["375x812"], themes: ["light"] });
  assert.equal(calls.find((c) => c.action === "design-open").html, "<p>inline me</p>", "a file the sandbox cannot see goes inline");

  // A member: private URLs refused, the chat's own preview allowed.
  const member = tool({ member: true, previewPorts: () => [41001] });
  assert.equal((await member.execute({ target: "http://169.254.169.254/latest/" })).isError, true);
  assert.equal((await member.execute({ target: "http://intranet.example/" })).isError, true);
  assert.match(parse(await member.execute({ target: "http://127.0.0.1:41001/", viewports: ["375x812"], themes: ["light"] })).report, /^design_check: 0 FAIL/);

  // Lint: a file outside the roots is an INFO line, not a failed call.
  const lint = parse(await tool().execute({ files: ["/etc/hostname"] }));
  assert.equal(lint.lint[0].rule, "outside-workspace");

  // No sandbox and no local browser: unavailable, which the gate does not loop on.
  assert.match(parse(await tool({ sandbox: null }).execute({ target: "http://example.com/" })).report, /^design_check: unavailable/);
});
