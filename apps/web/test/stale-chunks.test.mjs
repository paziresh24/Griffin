import test from "node:test";
import assert from "node:assert/strict";
import { isStaleChunk, reloadOnce, watchStaleChunks } from "../src/stale-chunks.js";

test("a lazy piece gone after an update reloads the page once a minute at most", () => {
  assert.ok(isStaleChunk("Failed to fetch dynamically imported module: https://x/assets/a-1.js"));
  assert.ok(!isStaleChunk("TypeError: x is undefined"));
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  let reloads = 0;
  assert.equal(reloadOnce(storage, 1_000_000, () => reloads++), true);
  assert.equal(reloadOnce(storage, 1_030_000, () => reloads++), false);
  assert.equal(reloadOnce(storage, 1_100_000, () => reloads++), true);
  assert.equal(reloads, 2);
});


test("Vite keeps a failed import rejected while scheduling a reload", () => {
  const events = new EventTarget();
  let reloads = 0;
  let at;
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const previousLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    getItem: () => at, setItem: (_key, value) => { at = value; },
  } });
  Object.defineProperty(globalThis, "location", { configurable: true, value: { reload: () => reloads++ } });
  try {
    watchStaleChunks(events);
    assert.equal(events.dispatchEvent(new Event("vite:preloadError", { cancelable: true })), true);
    assert.equal(events.dispatchEvent(new Event("vite:preloadError", { cancelable: true })), true);
    assert.equal(reloads, 1);
  } finally {
    if (previousStorage) Object.defineProperty(globalThis, "sessionStorage", previousStorage);
    else delete globalThis.sessionStorage;
    if (previousLocation) Object.defineProperty(globalThis, "location", previousLocation);
    else delete globalThis.location;
  }
});

test("a lost chunk never reloads over unsaved work", () => {
  let reloaded = 0;
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  assert.equal(reloadOnce(storage, 1_000_000, () => reloaded++, () => false), false);
  assert.equal(reloaded, 0);
  assert.equal(reloadOnce(storage, 1_000_000, () => reloaded++, () => true), true);
  assert.equal(reloaded, 1);
});
