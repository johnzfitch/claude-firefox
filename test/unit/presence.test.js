import test from "node:test";
import assert from "node:assert/strict";
import { createPresence } from "../../extension/background/presence.js";

function setup() {
  const calls = [];
  const membership = new Map([[1, "s"], [2, "s"]]);
  const stopped = new Set();
  const sessions = {
    sessionOfTab: async (tab) => membership.get(tab.id) ?? null,
    sessionTabs: async (id) => [...membership].filter(([, s]) => s === id).map(([tabId]) => ({ id: tabId })),
  };
  const content = { call: async (tabId, frameId, op, args) => { calls.push([tabId, op, args.state]); } };
  const presence = createPresence({ api: { tabs: { sendMessage: async (tabId, message) => { calls.push([tabId, "dialogs.enable", message.args.on]); } } }, content, sessions, stops: { ready: Promise.resolve(), has: (id) => stopped.has(id) } });
  return { presence, calls, membership, stopped };
}

test("session tabs are told their state and other tabs are left alone", async () => {
  const { presence, calls } = setup();
  await presence.refreshTab({ id: 1 });
  await presence.refreshTab({ id: 9 });
  assert.deepEqual(calls, [[1, "indicator.session", "active"], [1, "dialogs.enable", true]]);
});

test("a stopped session shows Resume in every tab, and a tab that left the session is cleared once", async () => {
  const { presence, calls, membership, stopped } = setup();
  stopped.add("s");
  await presence.refreshSession("s");
  assert.deepEqual(calls, [[1, "indicator.session", "stopped"], [2, "indicator.session", "stopped"], [1, "dialogs.enable", false], [2, "dialogs.enable", false]]);
  membership.delete(2);
  await presence.refreshTab({ id: 2 });
  await presence.refreshTab({ id: 2 });
  assert.deepEqual(calls.slice(4), [[2, "indicator.session", null], [2, "dialogs.enable", false]]);
});

test("stateFor reports the state and marks the tab so a later departure clears it", async () => {
  const { presence, calls, membership } = setup();
  assert.equal(await presence.stateFor({ id: 1 }), "active");
  assert.equal(await presence.stateFor({ id: 9 }), null);
  membership.delete(1);
  await presence.refreshTab({ id: 1 });
  await presence.refreshTab({ id: 9 });
  assert.deepEqual(calls, [[1, "indicator.session", null], [1, "dialogs.enable", false]]);
});

test("refreshTabs continues past a tab that fails", async () => {
  const { presence, calls, membership } = setup();
  membership.get = (id) => { if (id === 9) throw new Error("boom"); return Map.prototype.get.call(membership, id); };
  await presence.refreshTabs([{ id: 9 }, { id: 1 }, { id: 2 }]);
  assert.deepEqual(calls, [[1, "indicator.session", "active"], [2, "indicator.session", "active"], [1, "dialogs.enable", true], [2, "dialogs.enable", true]]);
});

test("dialog auto-answering is on only for tabs of a running session", async () => {
  const { presence, stopped } = setup();
  assert.equal(await presence.dialogsEnabled({ id: 1 }), true);
  assert.equal(await presence.dialogsEnabled({ id: 9 }), false);
  stopped.add("s");
  assert.equal(await presence.dialogsEnabled({ id: 1 }), false);
});

test("a tab that answered dialogsEnabled is switched off when it leaves the session", async () => {
  const { presence, calls, membership } = setup();
  assert.equal(await presence.dialogsEnabled({ id: 1 }), true);
  membership.delete(1);
  await presence.refreshTab({ id: 1 });
  assert.deepEqual(calls, [[1, "indicator.session", null], [1, "dialogs.enable", false]]);
});

test("a tab moving into or out of a group is refreshed, and other updates before load completes are not", async () => {
  let onUpdated;
  const refreshed = [];
  const tabs = { onUpdated: { addListener: (fn) => { onUpdated = fn; } }, onAttached: { addListener: () => {} }, onRemoved: { addListener: () => {} }, sendMessage: async () => {} };
  const sessions = { sessionOfTab: async () => "s" };
  createPresence({ api: { tabs }, content: { call: async (tabId) => { refreshed.push(tabId); } }, sessions, stops: { ready: Promise.resolve(), has: () => false } }).install();
  onUpdated(1, { groupId: 5 }, { id: 1 });
  onUpdated(2, { title: "x" }, { id: 2 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(refreshed, [1]);
});
