import test from "node:test";
import assert from "node:assert/strict";
import { createOwners } from "../../extension/background/owners.js";
import { createSessions } from "../../extension/background/sessions.js";
import { createStrays } from "../../extension/background/strays.js";

const ID = "abcd1234-0000-4000-8000-000000000000";
const flush = () => new Promise((resolve) => setImmediate(resolve));

// A browser with the user's window (1) focused. Like Firefox, it reports a tab the add-on creates (onCreated) before
// tabs.create resolves, unless lateEvents is set, when it reports it afterwards.
function fakeBrowser({ lateEvents = false } = {}) {
  let nextTab = 100;
  let nextWindow = 2;
  const tabs = new Map();
  const windows = new Map([[1, { id: 1, type: "normal", incognito: false, focused: true }]]);
  const windowValues = new Map();
  const tabValues = new Map();
  const log = [];
  const hooks = { created: () => {}, attached: () => {}, query: () => {} };
  const copy = (t) => ({ ...t });
  const addTab = (props) => {
    const tab = { id: nextTab++, url: "about:blank", title: "New Tab", active: false, incognito: false, groupId: -1, ...props };
    tabs.set(tab.id, tab);
    return tab;
  };
  // What Firefox does for a tab it opens itself, such as a link from another program: no opener, reported at once.
  const appear = (props) => {
    const tab = addTab(props);
    hooks.created(copy(tab));
    return tab;
  };
  // Firefox reports the tab as an event of its own, after the call that created it returned its promise.
  // What Firefox does to reopen a closed tab: a new ID, the old tab's values, no opener, its window, reported at once.
  const reopen = (closed, windowId = closed.windowId) => {
    tabs.delete(closed.id);
    const tab = addTab({ windowId, url: closed.url, title: closed.title });
    for (const [key, value] of [...tabValues]) if (key.startsWith(`${closed.id}:`)) tabValues.set(`${tab.id}:${key.slice(`${closed.id}:`.length)}`, value);
    hooks.created(copy(tab));
    return tab;
  };
  const report = (tab) => (lateEvents ? setImmediate(() => hooks.created(copy(tab))) : queueMicrotask(() => hooks.created(copy(tab))));
  const api = {
    windows: {
      WINDOW_ID_NONE: -1,
      create: async ({ url, focused, tabId }) => {
        const id = nextWindow++;
        windows.set(id, { id, type: "normal", incognito: false, focused: Boolean(focused) });
        if (tabId != null) {
          tabs.get(tabId).windowId = id;
          log.push(["window for tab", tabId, id]);
          return { id, tabs: [copy(tabs.get(tabId))] };
        }
        const tab = addTab({ windowId: id, url, active: true });
        report(tab);
        return { id, tabs: [copy(tab)] };
      },
      get: async (id) => {
        if (!windows.has(id)) throw new Error(`Invalid window ID: ${id}`);
        return { ...windows.get(id) };
      },
      getAll: async ({ windowTypes } = {}) => [...windows.values()].filter((w) => !windowTypes || windowTypes.includes(w.type)).map((w) => ({ ...w })),
      getLastFocused: async () => ({ ...([...windows.values()].find((w) => w.focused) ?? [...windows.values()].at(-1)) }),
      update: async (id, props) => {
        if (props.focused) for (const w of windows.values()) w.focused = w.id === id;
        Object.assign(windows.get(id), props);
      },
    },
    sessions: {
      setWindowValue: async (id, key, value) => { windowValues.set(`${id}:${key}`, structuredClone(value)); },
      getWindowValue: async (id, key) => structuredClone(windowValues.get(`${id}:${key}`)),
      removeWindowValue: async (id, key) => { windowValues.delete(`${id}:${key}`); },
      setTabValue: async (id, key, value) => { tabValues.set(`${id}:${key}`, value); },
      getTabValue: async (id, key) => tabValues.get(`${id}:${key}`),
      removeTabValue: async (id, key) => { tabValues.delete(`${id}:${key}`); },
    },
    tabs: {
      create: async ({ windowId, url = "about:blank", active = true, openerTabId }) => {
        const tab = addTab({ windowId, url, active, openerTabId });
        report(tab);
        return copy(tab);
      },
      get: async (id) => {
        if (!tabs.has(id)) throw new Error(`Invalid tab ID: ${id}`);
        return copy(tabs.get(id));
      },
      query: async ({ windowId }) => {
        hooks.query(windowId);
        return [...tabs.values()].filter((t) => t.windowId === windowId).map(copy);
      },
      move: async (id, { windowId }) => {
        if (api.tabs.failMove) throw new Error("can't move");
        tabs.get(id).windowId = windowId;
        hooks.attached(id, windowId);
        log.push(["moved", id, windowId]);
      },
      update: async (id, props) => { Object.assign(tabs.get(id), props); },
      remove: async (ids) => { for (const id of [].concat(ids)) tabs.delete(id); },
    },
  };
  return { api, tabs, windows, tabValues, log, hooks, addTab, appear, reopen };
}

// Sessions and strays wired as main.js wires them.
function setup(browser) {
  const sessions = createSessions(browser.api);
  const strays = createStrays({ api: browser.api, sessions });
  const handled = [];
  const adopted = [];
  browser.hooks.created = (tab) => {
    handled.push(strays.created(tab));
    adopted.push(sessions.adoptOpened(tab));
  };
  browser.hooks.attached = (tabId, windowId) => sessions.attached(tabId, windowId);
  strays.focused(1);
  return { sessions, strays, handled, settled: async () => { await flush(); await Promise.all([...handled, ...adopted]); await flush(); } };
}

async function openSession(sessions) {
  const ctx = await sessions.context(ID, { createIfEmpty: true });
  return { windowId: ctx.windowId, tabId: ctx.availableTabs[0].tabId };
}

test("a tab that appears in Claude's window without Claude opening it is never Claude's, and moves to the user's window", async () => {
  const browser = fakeBrowser();
  const { sessions, handled, settled } = setup(browser);
  const session = await openSession(sessions);
  await settled();
  const before = await sessions.context(ID);
  // A link from another program, put in Claude's window because it was used last.
  const link = browser.appear({ windowId: session.windowId, url: "about:blank", title: "example.com/?from-mail" });
  // Before anything is awaited, the tab is already not Claude's.
  assert.equal(sessions.isOutside(link.id), true);
  await assert.rejects(sessions.ownedTab(ID, link.id), /not in this session's window/);
  assert.equal(await sessions.sessionOfTab(link), null);
  assert.equal(await handled.at(-1), true);
  await settled();
  assert.deepEqual([browser.tabs.get(link.id).windowId, browser.tabs.get(link.id).active, browser.windows.get(1).focused], [1, true, true]);
  // Claude never saw it, and the stored mark, needed only while a tab is in Claude's window, is gone.
  assert.deepEqual(await sessions.context(ID), before);
  assert.equal(browser.tabValues.has(`${link.id}:claudeOutside`), false);
  assert.equal(await sessions.tabChanges(ID), "");
});

for (const lateEvents of [false, true]) {
  test(`tabs the add-on opens in Claude's window stay Claude's (reported ${lateEvents ? "after" : "before"} tabs.create resolves)`, async () => {
    const browser = fakeBrowser({ lateEvents });
    const { sessions, settled } = setup(browser);
    const session = await openSession(sessions);
    const tab = await sessions.createTab(ID);
    await settled();
    assert.equal(sessions.isOutside(tab.id), false);
    assert.equal((await sessions.ownedTab(ID, tab.id)).windowId, session.windowId);
    assert.deepEqual(browser.log.filter(([kind]) => kind === "moved"), []);
    assert.deepEqual((await sessions.context(ID)).availableTabs.map((t) => t.tabId), [session.tabId, tab.id]);
  });
}

test("a tab a page in Claude's window opens stays Claude's; a tab opened in the user's window and dragged in is handed over", async () => {
  const browser = fakeBrowser();
  const { sessions, settled } = setup(browser);
  const session = await openSession(sessions);
  const child = browser.appear({ windowId: session.windowId, openerTabId: session.tabId });
  const mine = browser.appear({ windowId: 1 });
  await settled();
  assert.equal(sessions.isOutside(child.id), false);
  await sessions.ownedTab(ID, child.id);
  // Dragging attaches the tab; no new tab is reported.
  browser.tabs.get(mine.id).windowId = session.windowId;
  await sessions.ownedTab(ID, mine.id);
  assert.deepEqual(browser.log.filter(([kind]) => kind === "moved"), []);
});

test("a tab that can't be moved stays marked; dragging it into Claude's window again hands it over", async () => {
  const browser = fakeBrowser();
  const { sessions, handled, settled } = setup(browser);
  const session = await openSession(sessions);
  browser.api.tabs.failMove = true;
  const link = browser.appear({ windowId: session.windowId });
  assert.equal(await handled.at(-1), true);
  await settled();
  assert.equal(browser.tabs.get(link.id).windowId, session.windowId);
  await assert.rejects(sessions.ownedTab(ID, link.id), /not in this session's window/);
  assert.equal((await sessions.context(ID)).availableTabs.some((t) => t.tabId === link.id), false);
  assert.equal(await sessions.tabChanges(ID), "");
  // A tab the marked tab opens in Claude's window is the user's too, and is not adopted.
  const child = browser.appear({ windowId: session.windowId, openerTabId: link.id });
  await settled();
  assert.equal(sessions.isOutside(child.id), true);
  await sessions.adoptOpened(child);
  await assert.rejects(sessions.ownedTab(ID, child.id), /not in this session's window/);
  // The user drags it out, where it stays marked, and back in.
  browser.tabs.get(link.id).windowId = 1;
  sessions.attached(link.id, 1);
  assert.equal(sessions.isOutside(link.id), true);
  browser.tabs.get(link.id).windowId = session.windowId;
  sessions.attached(link.id, session.windowId);
  await sessions.ownedTab(ID, link.id);
});

test("the mark is kept on the tab, so it outlives an add-on reload", async () => {
  const browser = fakeBrowser();
  const first = setup(browser);
  const session = await openSession(first.sessions);
  browser.api.tabs.failMove = true;
  const link = browser.appear({ windowId: session.windowId });
  await first.settled();
  assert.equal(browser.tabValues.get(`${link.id}:claudeOutside`), true);
  // A reloaded add-on finds the session again from the window's stored value.
  const reloaded = createSessions(browser.api);
  const ctx = await reloaded.context(ID);
  assert.deepEqual(ctx.availableTabs.map((t) => t.tabId), [session.tabId]);
  await assert.rejects(reloaded.ownedTab(ID, link.id), /not in this session's window/);
});

test("after an add-on reload, a tab that appears in a session's window before the session's next call is still the user's", async () => {
  const browser = fakeBrowser();
  const first = setup(browser);
  const session = await openSession(first.sessions);
  await first.settled();
  // The add-on reloads: nothing is loaded until the session's next call.
  const { sessions, settled } = setup(browser);
  const link = browser.appear({ windowId: session.windowId });
  assert.equal(sessions.isOutside(link.id), true);
  await settled();
  assert.equal(browser.tabs.get(link.id).windowId, 1);
  // A tab the user opens in their own window is not left marked.
  const mine = browser.appear({ windowId: 1 });
  await settled();
  assert.equal(sessions.isOutside(mine.id), false);
  assert.equal(browser.tabValues.has(`${mine.id}:claudeOutside`), false);
  // The session's next call loads it, and the tab was never Claude's, even if it couldn't be moved.
  browser.api.tabs.failMove = true;
  const stuck = browser.appear({ windowId: session.windowId });
  await settled();
  const ctx = await sessions.context(ID);
  assert.deepEqual(ctx.availableTabs.map((t) => t.tabId), [session.tabId]);
  await assert.rejects(sessions.ownedTab(ID, stuck.id), /not in this session's window/);
});

test("a closed tab reopened in Claude's window goes back to whoever had it", async () => {
  const browser = fakeBrowser();
  const { sessions, settled } = setup(browser);
  const session = await openSession(sessions);
  // Claude's: the session's first tab, one from tabs_create, one a page opened, and one the user handed over by dragging.
  const created = await sessions.createTab(ID);
  const child = browser.appear({ windowId: session.windowId, openerTabId: session.tabId });
  const handed = browser.appear({ windowId: 1 });
  await settled();
  browser.tabs.get(handed.id).windowId = session.windowId;
  sessions.attached(handed.id, session.windowId);
  // The user's: a link that couldn't be moved out.
  browser.api.tabs.failMove = true;
  const link = browser.appear({ windowId: session.windowId });
  await settled();
  browser.api.tabs.failMove = false;
  const claudes = [session.tabId, created.id, child.id, handed.id].map((id) => browser.reopen(browser.tabs.get(id)));
  const mine = browser.reopen(browser.tabs.get(link.id));
  await settled();
  for (const tab of claudes) {
    assert.equal(sessions.isOutside(tab.id), false);
    assert.equal((await sessions.ownedTab(ID, tab.id)).windowId, session.windowId);
  }
  assert.deepEqual(browser.log.filter(([kind]) => kind === "moved").map(([, id]) => id), [mine.id]);
  assert.equal(browser.tabs.get(mine.id).windowId, 1);
  // Claude is told the reopened tabs are back.
  assert.deepEqual((await sessions.context(ID)).availableTabs.map((t) => t.tabId).sort(), claudes.map((t) => t.id).sort());
});

test("a reopened tab is Claude's only in its own session's window, and only while it was there when closed", async () => {
  const browser = fakeBrowser();
  const { sessions, settled } = setup(browser);
  const session = await openSession(sessions);
  const other = (await sessions.context("ffff0000-0000-4000-8000-000000000000", { createIfEmpty: true })).windowId;
  const tab = await sessions.createTab(ID);
  await settled();
  // Reopened in another session's window: not that session's, so it goes to the user.
  const elsewhere = browser.reopen(browser.tabs.get(tab.id), other);
  await settled();
  assert.equal(browser.tabs.get(elsewhere.id).windowId, 1);
  // A tab of Claude's that the user drags out is theirs: reopened in Claude's window, it goes back to them.
  const second = await sessions.createTab(ID);
  browser.tabs.get(second.id).windowId = 1;
  sessions.attached(second.id, 1);
  await settled();
  const back = browser.reopen(browser.tabs.get(second.id), session.windowId);
  await settled();
  assert.equal(browser.tabs.get(back.id).windowId, 1);
});

test("a link that lands while a call is loading the session after an add-on reload is not taken for Claude's", async () => {
  const browser = fakeBrowser();
  const first = setup(browser);
  const session = await openSession(first.sessions);
  await first.settled();
  const { sessions, settled } = setup(browser);
  browser.api.tabs.failMove = true;
  // The link lands just as the session's next call lists the window's tabs to load the session.
  let link;
  browser.hooks.query = (windowId) => {
    if (windowId !== session.windowId || link) return;
    link = browser.appear({ windowId });
  };
  const ctx = await sessions.context(ID);
  assert.ok(link);
  await settled();
  assert.equal(ctx.availableTabs.some((t) => t.tabId === link.id), false);
  await assert.rejects(sessions.ownedTab(ID, link.id), /not in this session's window/);
  assert.equal(browser.tabValues.has(`${link.id}:claudeTab`), false);
});

test("a session that ends leaves its tabs unnoted, so a later session with the same ID can't take one back", async () => {
  const browser = fakeBrowser();
  const { sessions, settled } = setup(browser);
  const session = await openSession(sessions);
  await settled();
  assert.equal(browser.tabValues.get(`${session.tabId}:claudeTab`), ID);
  await sessions.close(ID);
  assert.equal(browser.tabValues.has(`${session.tabId}:claudeTab`), false);
});

test("a tab of Claude's reopened after an add-on reload, before the session's next call, is still Claude's", async () => {
  const browser = fakeBrowser();
  const first = setup(browser);
  const session = await openSession(first.sessions);
  const tab = await first.sessions.createTab(ID);
  await first.settled();
  const { sessions, settled } = setup(browser);
  const reopened = browser.reopen(browser.tabs.get(tab.id));
  await settled();
  assert.equal(browser.tabs.get(reopened.id).windowId, session.windowId);
  await sessions.ownedTab(ID, reopened.id);
});

test("the tab goes to the window the user focused last, never a session's; with none, to a window of its own", async () => {
  const browser = fakeBrowser();
  const { sessions, strays, settled } = setup(browser);
  const session = await openSession(sessions);
  browser.windows.set(5, { id: 5, type: "normal", incognito: false, focused: false });
  browser.windows.set(6, { id: 6, type: "popup", incognito: false, focused: false });
  strays.focused(5);
  // Focusing Claude's window, a popup or no window at all doesn't count.
  strays.focused(session.windowId);
  strays.focused(-1);
  const toFive = browser.appear({ windowId: session.windowId });
  await settled();
  assert.equal(browser.tabs.get(toFive.id).windowId, 5);
  // A private tab only goes to a private window; there is none, so it gets one of its own.
  const secret = browser.appear({ windowId: session.windowId, incognito: true });
  await settled();
  assert.ok(browser.log.some(([kind, tabId]) => kind === "window for tab" && tabId === secret.id));
  assert.notEqual(browser.tabs.get(secret.id).windowId, session.windowId);
});

test("a grouped session's window is the user's, so a new tab there outside the group is left alone", async () => {
  const browser = fakeBrowser();
  const sessions = createSessions(browser.api, { grouped: true });
  const strays = createStrays({ api: browser.api, sessions });
  // Without tab groups a grouped session can't start, so it is recovered from a stored value instead.
  await browser.api.sessions.setWindowValue(1, `claudeSession:${ID}`, { sessionId: ID, role: "main", stopped: false, groupId: null });
  await sessions.context(ID);
  const tab = browser.addTab({ windowId: 1 });
  assert.equal(await strays.created(tab), false);
  assert.equal(sessions.isOutside(tab.id), false);
});

test("owners never gives a marked tab to a session, even through its opener", async () => {
  const opener = { id: 1, windowId: 10 };
  const marked = { id: 2, windowId: 10, openerTabId: 1 };
  const api = { tabs: { get: async (id) => (id === 1 ? opener : marked) } };
  const sessions = { isOutside: (id) => id === 2, sessionOfTab: async (tab) => (tab.id === 1 ? "s" : null) };
  const owners = createOwners({ api, sessions });
  assert.equal(await owners.sessionOf(2), null);
  assert.equal(await owners.sessionOf(1), "s");
});
