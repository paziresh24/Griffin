import "./style.css";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import Lenis from "lenis";
import { createScene } from "./scene.js";
import { CMD, PROMPT, COLLEAGUE } from "./texts.js";

gsap.registerPlugin(ScrollTrigger);
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

// ---- smooth scroll (Lenis) driving ScrollTrigger
let lenis = null;
if (!reduced) {
  lenis = new Lenis({ duration: 1.15, smoothWheel: true });
  lenis.on("scroll", ScrollTrigger.update);
  gsap.ticker.add((t) => lenis.raf(t * 1000));
  gsap.ticker.lagSmoothing(0);
  $$('a[href^="#"]').forEach((a) =>
    a.addEventListener("click", (e) => {
      const id = a.getAttribute("href");
      if (id.length < 2) return;
      const el = $(id);
      if (!el) return;
      e.preventDefault();
      lenis.scrollTo(el, { offset: -70 });
    }),
  );
}

// ---- hero WebGL
let scene = null;
try {
  scene = createScene($("#gl"), { reduced });
} catch (err) {
  document.documentElement.classList.add("no-webgl");
}

// ---- split headings into words (never letters: Persian letters join)
$$(".split").forEach((h) => {
  const walk = (node) => {
    [...node.childNodes].forEach((n) => {
      if (n.nodeType === 3) {
        const frag = document.createDocumentFragment();
        n.textContent.split(/(\s+)/).forEach((part) => {
          if (!part) return;
          if (/^\s+$/.test(part)) frag.append(part);
          else {
            const w = document.createElement("span");
            w.className = "w";
            const i = document.createElement("span");
            i.className = "wi";
            i.textContent = part;
            w.append(i);
            frag.append(w);
          }
        });
        n.replaceWith(frag);
      } else if (n.nodeType === 1) walk(n);
    });
  };
  walk(h);
});

if (!reduced) {
  // hero entrance
  const tl = gsap.timeline({ defaults: { ease: "expo.out" } });
  tl.from(".hero .split .wi", { yPercent: 110, opacity: 0, duration: 1.3, stagger: 0.07 }, 0.15)
    .from(".hero .reveal-up", { y: 26, opacity: 0, duration: 1.1, stagger: 0.1 }, 0.55)
    .from(".nav", { y: -30, opacity: 0, duration: 1 }, 0.2);

  // headings elsewhere: words rise as they enter
  $$(".split").forEach((h) => {
    if (h.closest(".hero")) return;
    gsap.from($$(".wi", h), {
      yPercent: 105,
      opacity: 0,
      duration: 1.1,
      ease: "expo.out",
      stagger: 0.05,
      scrollTrigger: { trigger: h, start: "top 85%" },
    });
  });
  $$(".reveal-up").forEach((el) => {
    if (el.closest(".hero")) return;
    gsap.from(el, { y: 34, opacity: 0, duration: 1, ease: "power3.out", scrollTrigger: { trigger: el, start: "top 88%" } });
  });

  // hero leaves: the scene dims and drifts, the copy lifts
  ScrollTrigger.create({
    trigger: ".hero",
    start: "top top",
    end: "bottom top",
    scrub: true,
    onUpdate: (st) => scene?.setProgress(st.progress),
  });
  gsap.to(".hero-inner", { yPercent: -18, opacity: 0.15, ease: "none", scrollTrigger: { trigger: ".hero", start: "top top", end: "bottom top", scrub: true } });

  // showcase: the real app window rises out of perspective
  gsap.fromTo(
    "#window",
    { rotateX: 28, scale: 0.82, y: 60 },
    { rotateX: 0, scale: 1, y: 0, ease: "none", scrollTrigger: { trigger: ".stage3d", start: "top 95%", end: "top 25%", scrub: 1 } },
  );
  gsap.fromTo("#phone", { y: 160, rotate: -8, opacity: 0 }, { y: 0, rotate: -4, opacity: 1, ease: "none", scrollTrigger: { trigger: ".stage3d", start: "top 70%", end: "top 15%", scrub: 1 } });

  // bento: cards rise in a stagger, screenshots drift inside their frames
  gsap.from(".bento .card", { y: 70, opacity: 0, duration: 1.1, ease: "expo.out", stagger: 0.12, scrollTrigger: { trigger: ".bento", start: "top 80%" } });

  // how: pinned, the step and the screenshot follow the scroll
  const steps = $$(".how .step");
  const shots = $$(".how .hv");
  const bar = $(".how .progress span");
  const mm = gsap.matchMedia();
  mm.add("(min-width: 900px)", () => {
    ScrollTrigger.create({
      trigger: ".how",
      start: "top top",
      end: "+=" + steps.length * 70 + "%",
      pin: ".how-pin",
      scrub: true,
      onUpdate: (st) => {
        const i = Math.min(steps.length - 1, Math.floor(st.progress * steps.length));
        steps.forEach((s, k) => s.classList.toggle("is-on", k === i));
        shots.forEach((s, k) => s.classList.toggle("is-on", k === i));
        bar.style.transform = `scaleX(${st.progress})`;
      },
    });
  });
  mm.add("(max-width: 899px)", () => {
    steps.forEach((s) => s.classList.add("is-on"));
  });

  // uses: a horizontal rail, pinned (in RTL the rail moves toward the right)
  mm.add("(min-width: 900px)", () => {
    const rail = $(".rail");
    const dist = () => rail.scrollWidth - rail.parentElement.clientWidth + 80;
    gsap.to(rail, {
      x: () => dist(),
      ease: "none",
      scrollTrigger: { trigger: ".uses", start: "top top", end: () => "+=" + dist(), pin: ".uses-pin", scrub: 1, invalidateOnRefresh: true },
    });
  });

  // card tilt on pointer
  $$(".tilt").forEach((card) => {
    const rx = gsap.quickTo(card, "rotationX", { duration: 0.6, ease: "power3" });
    const ry = gsap.quickTo(card, "rotationY", { duration: 0.6, ease: "power3" });
    card.addEventListener("pointermove", (e) => {
      const r = card.getBoundingClientRect();
      ry(((e.clientX - r.left) / r.width - 0.5) * 7);
      rx(-((e.clientY - r.top) / r.height - 0.5) * 7);
    });
    card.addEventListener("pointerleave", () => {
      rx(0);
      ry(0);
    });
  });

  // terminal: type the command when it comes into view
  const typed = $("#typed");
  ScrollTrigger.create({
    trigger: ".term",
    start: "top 85%",
    once: true,
    onEnter: () => {
      let i = 0;
      const tick = () => {
        typed.textContent = CMD.slice(0, ++i);
        if (i < CMD.length) setTimeout(tick, 18 + Math.random() * 30);
      };
      tick();
    },
  });
} else {
  $("#typed").textContent = CMD;
  $$(".how .step, .how .hv").forEach((s) => s.classList.add("is-on"));
}

// ---- nav background after the hero
ScrollTrigger.create({ start: 80, onToggle: (st) => $("#nav").classList.toggle("solid", st.isActive) });

// ---- copy buttons
const TEXT = { cmd: CMD, prompt: PROMPT, colleague: COLLEAGUE };
const SAID = { cmd: "دستور نصب کپی شد؛ در ترمینال سرور پیست کنید", prompt: "پرامپت کپی شد؛ در ChatGPT یا Claude پیست کنید", colleague: "پیام کپی شد؛ برای همکار فنی بفرستید" };
const toast = $("#toast");
let toastTimer = 0;
function say(msg) {
  toast.textContent = msg;
  toast.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("on"), 2600);
}
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const a = document.createElement("textarea");
    a.value = text;
    a.style.cssText = "position:fixed;opacity:0";
    document.body.append(a);
    a.select();
    document.execCommand("copy");
    a.remove();
  }
}
$$("[data-copy]").forEach((b) =>
  b.addEventListener("click", async () => {
    await copy(TEXT[b.dataset.copy]);
    say(SAID[b.dataset.copy]);
    if (!reduced) gsap.fromTo(b, { scale: 0.96 }, { scale: 1, duration: 0.5, ease: "elastic.out(1,0.4)" });
  }),
);
$("#prompt-prev").textContent = PROMPT;

window.addEventListener("load", () => ScrollTrigger.refresh());
