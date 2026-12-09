import test from "node:test";
import assert from "node:assert/strict";
import { createOwners } from "../../extension/background/owners.js";

function setup() {
  const listeners = {};
  const event = (name) => ({ addListener: (listener) => { listeners[name] = listener; } });
  const tabs = new Map([[1, { id: 1, windowId: 10 }], [2, { id: 2, windowId: 20 }], [3, { id: 3, windowId: 30 }]]);
  let gets = 0;
  const api = {
    tabs: {
      get: async (id) => { gets += 1; if (!tabs.has(id)) throw new Error("no tab"); return tabs.get(id); },
      onAttached: event("attached"), onDetached: event("detached"), onUpdated: event("updated"), onRemoved: event("removed"),
    },
  };
  const sessionWindows = new Set([10]);
  const sessions = { sessionOfTab: async (tab) => (sessionWindows.has(tab.windowId) ? "s" : null) };
  const owners = createOwners({ api, sessions });
  owners.install();
  return { owners, listeners, tabs, sessionWindows, gets: () => gets };
}

test("a tab's owner is looked up once and then cached, for the user's tabs too", async () => {
  const { owners, gets } = setup();
  assert.equal(await owners.sessionOf(1), "s");
  assert.equal(await owners.sessionOf(2), null);
  const before = gets();
  for (let i = 0; i < 20; i++) await Promise.all([owners.sessionOf(1), owners.sessionOf(2)]);
  assert.equal(gets(), before);
});

test("a tab that moves, changes group or closes is looked up again, and a session's window change resets everything", async () => {
  const { owners, listeners, tabs, sessionWindows } = setup();
  assert.equal(await owners.sessionOf(2), null);
  tabs.get(2).windowId = 10;
  listeners.attached(2);
  assert.equal(await owners.sessionOf(2), "s");
  listeners.updated(2, { title: "x" });
  tabs.get(2).windowId = 20;
  assert.equal(await owners.sessionOf(2), "s", "a title change keeps the answer");
  listeners.updated(2, { groupId: 4 });
  assert.equal(await owners.sessionOf(2), null);
  sessionWindows.add(20);
  owners.reset();
  assert.equal(await owners.sessionOf(2), "s");
});

test("a popup is the session's through the tab that opened it, and a failed lookup isn't remembered", async () => {
  const { owners, tabs } = setup();
  assert.equal(await owners.sessionOf(3), null);
  owners.opened(3, 1);
  assert.equal(await owners.sessionOf(3), "s");
  assert.equal(await owners.sessionOf(9), null);
  tabs.set(9, { id: 9, windowId: 10 });
  assert.equal(await owners.sessionOf(9), "s");
});
