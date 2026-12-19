import test from "node:test";
import assert from "node:assert/strict";
import { createBackStack } from "../src/lib/back-stack.js";

function fakeWindow(initialHash = "#/c/1") {
  const entries = [{ state: null, hash: initialHash }];
  let idx = 0;
  const listeners = new Set();
  const win = {
    location: {
      get hash() { return entries[idx].hash; },
      set hash(v) {
        entries.splice(idx + 1);
        entries.push({ state: null, hash: v });
        idx = entries.length - 1;
      },
    },
    history: {
      get state() { return entries[idx].state; },
      pushState(state) {
        entries.splice(idx + 1);
        entries.push({ state, hash: entries[idx].hash });
        idx = entries.length - 1;
      },
      back() {
        if (idx > 0) {
          idx -= 1;
          for (const fn of [...listeners]) fn({ state: entries[idx].state });
        }
      },
    },
    addEventListener(type, fn) { if (type === "popstate") listeners.add(fn); },
    removeEventListener(type, fn) { if (type === "popstate") listeners.delete(fn); },
    _entries: entries,
    _index: () => idx,
  };
  return win;
}

test("hardware Back closes layers in LIFO order (sub-sheet -> sheet -> drawer)", () => {
  const win = fakeWindow();
  const bs = createBackStack(win);
  const closed = [];
  bs.push(() => closed.push("drawer"));
  bs.push(() => closed.push("sheet"));
  bs.push(() => closed.push("subsheet"));
  assert.equal(bs.size(), 3);

  win.history.back();
  assert.deepEqual(closed, ["subsheet"]);
  win.history.back();
  assert.deepEqual(closed, ["subsheet", "sheet"]);
  win.history.back();
  assert.deepEqual(closed, ["subsheet", "sheet", "drawer"]);
  assert.equal(bs.size(), 0);
  bs.destroy();
});

test("manual close rewinds its history entry without closing the layer beneath", () => {
  const win = fakeWindow();
  const bs = createBackStack(win);
  const closed = [];
  const rmDrawer = bs.push(() => closed.push("drawer"));
  const rmSheet = bs.push(() => closed.push("sheet"));

  // User taps backdrop to close sheet manually:
  rmSheet();
  assert.deepEqual(closed, []);
  assert.equal(bs.size(), 1);

  // Now hardware Back closes drawer:
  win.history.back();
  assert.deepEqual(closed, ["drawer"]);
  rmDrawer();
  assert.equal(bs.size(), 0);
  bs.destroy();
});

test("manual close after hash navigation does not rewind the new route", () => {
  const win = fakeWindow("#/c/1");
  const bs = createBackStack(win);
  const rmDrawer = bs.push(() => {});
  // User taps Settings inside drawer, changing hash before drawer closes:
  win.location.hash = "#/settings";
  rmDrawer();
  assert.equal(win.location.hash, "#/settings");
  bs.destroy();
});

test("a sheet and its sub-view closed together (older first) leave no dead history step", () => {
  const win = fakeWindow();
  const bs = createBackStack(win);
  const sheet = bs.push(() => {});
  const sub = bs.push(() => {});
  assert.equal(win._index(), 2);
  sheet(); // NovaSheet's effects clean up in order: the sheet's entry first, under the sub-view's
  assert.equal(win._index(), 2, "still under the sub-view's step");
  sub();
  assert.equal(win._index(), 0, "both steps gone");
  assert.equal(bs.size(), 0);
  bs.destroy();
});

test("navigating from inside the drawer replaces its history step (no dead Back)", () => {
  const win = fakeWindow("#/c/1");
  win.history.replaceState = (state, _title, url) => {
    win._entries[win._index()] = { state, hash: url };
  };
  let changes = 0;
  win.dispatchEvent = () => { changes += 1; };
  const bs = createBackStack(win);
  const close = bs.push(() => {});
  assert.equal(win._index(), 1);
  assert.equal(bs.replaceTop("/peers"), true);
  assert.equal(win.location.hash, "#/peers");
  assert.equal(changes, 1, "hashchange told");
  close();
  assert.equal(win._index(), 1, "the drawer's close takes nothing back");
  assert.deepEqual(win._entries.map((e) => e.hash), ["#/c/1", "#/peers"]);
  bs.destroy();
});
