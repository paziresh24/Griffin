// The board's «باز کردن» on a chore: once the chat has drawn, bring the card that made it into view
// (Tool.jsx marks it data-chore / data-chore-title) and flash it. Polled, because the chat loads
// after the hash changes; gives up quietly after a few seconds.
export function choreCard(doc, { choreId, title }) {
  const cards = [...doc.querySelectorAll("[data-chore]")];
  return cards.find((el) => choreId && el.dataset.chore === choreId) || cards.reverse().find((el) => title && el.dataset.choreTitle === title) || null;
}

export function focusChore(item, { tries = 40, every = 150 } = {}) {
  let n = 0;
  const timer = setInterval(() => {
    const el = choreCard(document, item);
    if (!el && ++n < tries) return;
    clearInterval(timer);
    if (!el) return;
    const show = () => el.scrollIntoView({ block: "center" }); // instant: a long chat is a long smooth scroll
    show();
    setTimeout(show, 500); // the thread's own scroll-to-bottom can land after the first one
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 2400);
  }, every);
}

// The sidebar's search opened this chat for words inside a message: once the chat has drawn, scroll to
// the newest place that holds them and paint them (CSS Custom Highlight, «search-hit» in styles.css;
// the DOM stays as React drew it). Arabic yeh/kaf match the Persian letters, and the half-space
// (\u200C) is left out on both sides, so \u00AB\u0645\u06CC\u0634\u0648\u062F\u00BB finds \u00AB\u0645\u06CC\u200C\u0634\u0648\u062F\u00BB; offsets map back to the page's own.
// Polled like focusChore; gives up quietly.
const foldChar = (text) => String(text).toLowerCase().replace(/\u064A/g, "\u06CC").replace(/\u0643/g, "\u06A9");
const ZWNJ = "\u200C";
const foldNeedle = (text) => foldChar(text).split(ZWNJ).join("");

/** [start, end) offsets in `text` (the page's own) of each place a needle sits, half-spaces skipped. */
export function matchOffsets(text, needles) {
  const raw = foldChar(text || "");
  const at = []; // folded index -> raw index
  let folded = "";
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === ZWNJ) continue;
    at.push(i);
    folded += raw[i];
  }
  at.push(raw.length);
  const out = [];
  for (const needle of needles.map(foldNeedle).filter(Boolean)) {
    for (let i = folded.indexOf(needle); i >= 0; i = folded.indexOf(needle, i + needle.length)) {
      out.push([at[i], at[i + needle.length - 1] + 1]);
    }
  }
  return out;
}

/** The phrase and its words as needles: { phrase: [..], words: [..] } (2 letters or more). */
export function needlesOf(query) {
  const phrase = foldChar(query).replace(/\s+/g, " ").trim();
  const words = phrase.split(/[^\p{L}\p{N}\u200C]+/u).filter((w) => [...foldNeedle(w)].length >= 2);
  return { phrase: [...foldNeedle(phrase)].length >= 2 ? [phrase] : [], words };
}

// The whole phrase first (its places only); none, then each word of it.
export function findText(root, query) {
  const { phrase, words } = needlesOf(query);
  if (!root || !words.length) return [];
  const exact = phrase.length ? rangesOf(root, phrase) : [];
  return exact.length ? exact : rangesOf(root, words);
}

function rangesOf(root, needles) {
  const doc = root.ownerDocument || document;
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
  const found = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (const [start, end] of matchOffsets(node.nodeValue || "", needles)) {
      const range = doc.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      found.push(range);
    }
  }
  return found;
}

// The chat's \u00AB\u067E\u06CC\u0627\u0645\u200C\u0647\u0627\u06CC \u0642\u0628\u0644\u06CC\u00BB button (Thread.jsx LoadEarlier), when there is an older page to fetch.
const earlierButton = () => document.querySelector("[data-griffin-chat] [data-load-earlier]:not([disabled])");
export const SEARCH_PAGES = 30; // older pages fetched at most to reach an old hit (40 messages each)

/** Paint `ranges` and bring the `pick`-th (default: the newest) into view. */
export function showRanges(ranges, pick = ranges.length - 1) {
  const target = ranges[pick]?.startContainer?.parentElement;
  const show = () => target?.scrollIntoView({ block: "center" });
  show();
  setTimeout(show, 500); // the thread's own scroll-to-bottom can land after the first one
  if (typeof CSS !== "undefined" && CSS.highlights && typeof Highlight === "function") {
    CSS.highlights.set("search-hit", new Highlight(...ranges));
    if (ranges[pick]) CSS.highlights.set("search-hit-current", new Highlight(ranges[pick]));
  }
}
/** In-chat search (ChatFind.jsx): the next place, older (-1) or newer (+1) from `at` among `count`, newest = last. */
export function stepIndex(at, count, dir) {
  if (!count) return -1;
  if (at < 0) return count - 1;
  return Math.min(count - 1, Math.max(0, at + dir));
}
export function clearHighlights() {
  if (typeof CSS === "undefined" || !CSS.highlights) return;
  CSS.highlights.delete("search-hit");
  CSS.highlights.delete("search-hit-current");
}

// A hit older than the page the chat opens with (24–40 messages) used to fail silently: once the chat
// has drawn and the words are not on it, the older pages are fetched one by one (the «پیام‌های قبلی»
// button) until they are, up to SEARCH_PAGES. Resolves with whether it found them.
export function focusText(query, { tries = 40, every = 150, pages = SEARCH_PAGES, keep = 8000 } = {}) {
  let n = 0;
  let fetched = 0;
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      // The messages only: not the title in the header, not the composer.
      const root = document.querySelector("[data-griffin-chat] [data-griffin-thread]");
      const ranges = findText(root, query);
      if (!ranges.length) {
        const older = root && n >= 4 ? earlierButton() : null; // the first page drew and holds nothing
        if (older && fetched < pages) {
          fetched += 1;
          n = 0;
          older.click();
          return;
        }
        if (++n < tries) return;
      }
      clearInterval(timer);
      if (!ranges.length) return resolve(false);
      showRanges(ranges);
      if (keep) setTimeout(clearHighlights, keep);
      resolve(true);
    }, every);
  });
}
