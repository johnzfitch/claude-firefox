import { shownAddress } from "./urls.js";

const COLORS = ["orange", "blue", "green", "purple", "cyan", "pink", "yellow", "red"];
const KEY = "claudeSession";
// Kept on a tab that appeared in a session's window without Claude opening it, so the mark outlives an add-on reload.
const OUTSIDE_KEY = "claudeOutside";
// Kept on each tab of a session's own windows, naming the session. Firefox restores a tab's values when it reopens a
// closed tab, so a reopened tab of Claude's goes back to Claude; a new tab has none.
const OWNED_KEY = "claudeTab";
const STATUS_SUFFIX = { new: "", busy: " · working", idle: "" };
export const tagOf = (sessionId) => `Claude · ${sessionId.slice(0, 4)}`;
export const NO_SESSION_MESSAGE = "This session has no window yet. Call tabs_context with createIfEmpty: true first.";
export const NEEDS_GROUPS_MESSAGE = "Claude sessions in this browser need tab groups. Set browser.tabs.groups.enabled to true in about:config.";

// A grouped session lives in a tab group of the user's window and owns only the tabs in that group, plus its popup windows.
// titleOf gives the title Claude is shown for a tab. onWindowsChanged runs whenever a session gains or loses a window,
// and onOutside whenever a tab is marked or unmarked as the user's (see arrived).
export function createSessions(api, { onLoaded = () => {}, grouped = false, titleOf = (tab) => tab.title, onWindowsChanged = () => {}, onOutside = () => {} } = {}) {
  const records = new Map();
  // Tabs in a session's window that are the user's, not Claude's (see arrived).
  const outside = new Set();
  // Tabs the add-on opened, and its tab and window creations still under way.
  const ours = new Set();
  const pending = new Set();
  const creating = new Map();
  const recovering = new Map();
  let opening = Promise.resolve();
  let nextColor = 0;

  const labelOf = (rec) => `${tagOf(rec.id)}${rec.stopped ? " · stopped" : STATUS_SUFFIX[rec.status]}`;

  // Firefox may leave the tab group APIs undefined instead of rejecting when groups are disabled.
  const groupCall = (fn) => Promise.resolve().then(fn);

  function newRecord(sessionId) {
    return { id: sessionId, main: null, windows: new Set(), grouped: false, groupId: null, color: null, status: "new", stopped: false, known: null };
  }

  const owns = (rec, tab) => !outside.has(tab.id) && rec.windows.has(tab.windowId) && !(rec.grouped && tab.windowId === rec.main && tab.groupId !== rec.groupId);

  // The session whose own window this is: its window, or a popup window one of its pages opened. A grouped session's
  // window is the user's.
  const sessionOfWindow = (windowId) => [...records.values()].find((rec) => rec.windows.has(windowId) && !(rec.grouped && windowId === rec.main)) ?? null;

  // Every tab and window the add-on opens goes through this, so that arrived can tell them from the user's.
  function ownOpen(creation, tabIdsOf) {
    const recorded = creation.then((result) => {
      for (const id of tabIdsOf(result)) ours.add(id);
      return result;
    });
    const settled = recorded.then(() => {}, () => {});
    pending.add(settled);
    settled.then(() => pending.delete(settled));
    return recorded;
  }

  // The session whose own window this is, loaded or not: a loaded session's, or the one named by the window's stored
  // value. A grouped session keeps its value on the user's window under a key of its own, so that window doesn't count.
  async function storedSessionOf(windowId) {
    const rec = sessionOfWindow(windowId);
    if (rec) return rec.id;
    const value = await api.sessions.getWindowValue(windowId, KEY).catch(() => undefined);
    return typeof value?.sessionId === "string" ? value.sessionId : null;
  }

  const isSessionWindowStored = async (windowId) => (await storedSessionOf(windowId)) != null;

  // Notes on a tab in one of the session's own windows that it is the session's. A grouped session's tabs in the user's
  // window aren't noted.
  function stamp(rec, tabIds) {
    if (!api.sessions.setTabValue) return;
    for (const tabId of tabIds) api.sessions.setTabValue(tabId, OWNED_KEY, rec.id).catch(() => {});
  }
  const ownWindow = (rec, windowId) => rec.windows.has(windowId) && !(rec.grouped && windowId === rec.main);

  function mark(tabId) {
    outside.add(tabId);
    onOutside(tabId);
    api.sessions.setTabValue?.(tabId, OUTSIDE_KEY, true)?.catch(() => {});
  }

  function unmark(tabId) {
    outside.delete(tabId);
    onOutside(tabId);
    api.sessions.removeTabValue?.(tabId, OUTSIDE_KEY)?.catch(() => {});
  }

  function register(rec) {
    rec.color ??= COLORS[nextColor++ % COLORS.length];
    records.set(rec.id, rec);
    onWindowsChanged();
  }

  async function applyLabel(rec) {
    const label = labelOf(rec);
    if (!rec.grouped) await api.windows.update(rec.main, { titlePreface: `${label} — ` }).catch(() => {});
    if (rec.groupId != null) await groupCall(() => api.tabGroups.update(rec.groupId, { title: label, color: rec.color })).catch(() => {});
  }

  // Several grouped sessions can share the user's window, so each keeps its own value there.
  const keyOf = (rec, windowId) => (rec.grouped && windowId === rec.main ? `${KEY}:${rec.id}` : KEY);
  const persist = (rec, windowId) => api.sessions.setWindowValue(windowId, keyOf(rec, windowId), { sessionId: rec.id, role: windowId === rec.main ? "main" : "popup", stopped: rec.stopped, groupId: rec.groupId });

  async function tabsOf(rec) {
    const lists = await Promise.all([...rec.windows].map((windowId) => api.tabs.query({ windowId })));
    return lists.flat().filter((tab) => owns(rec, tab));
  }

  // Resolves to false when the tabs could not be grouped. A group whose tabs all closed is gone, so a new one replaces it;
  // a group that still exists is kept, since replacing it would leave the session's other tabs behind.
  async function joinGroup(rec, tabIds) {
    if (rec.groupId != null) {
      if (await groupCall(() => api.tabs.group({ groupId: rec.groupId, tabIds })).then(() => true, () => false)) return true;
      if (await groupCall(() => api.tabGroups.get(rec.groupId)).then(() => true, () => false)) return false;
    }
    const groupId = await groupCall(() => api.tabs.group({ tabIds, createProperties: { windowId: rec.main } })).catch(() => null);
    if (groupId == null) return false;
    rec.groupId = groupId;
    // A session still being created is labelled and saved once it is registered.
    if (records.get(rec.id) === rec) {
      await persist(rec, rec.main).catch(() => {});
      await applyLabel(rec);
    }
    return true;
  }

  // Window values survive add-on reloads and Firefox restarts, unlike this background page's memory.
  async function scan(sessionId) {
    const rec = newRecord(sessionId);
    let savedGroupId = null;
    for (const win of await api.windows.getAll()) {
      for (const key of [KEY, `${KEY}:${sessionId}`]) {
        const value = await api.sessions.getWindowValue(win.id, key).catch(() => undefined);
        if (value?.sessionId !== sessionId) continue;
        rec.windows.add(win.id);
        if (value.role === "main") {
          rec.main = win.id;
          rec.grouped = key !== KEY;
          savedGroupId = value.groupId ?? null;
        }
        if (value.stopped) rec.stopped = true;
      }
    }
    if (rec.main == null) return null;
    const groups = await groupCall(() => api.tabGroups.query({ windowId: rec.main })).catch(() => []);
    // The title only holds part of the session ID, so the saved group ID comes first.
    const group = groups.find((g) => g.id === savedGroupId) ?? groups.find((g) => g.title === tagOf(sessionId) || g.title?.startsWith(`${tagOf(sessionId)} · `));
    rec.groupId = group?.id ?? null;
    rec.color = group?.color ?? null;
    return rec;
  }

  async function recover(sessionId) {
    const rec = await scan(sessionId);
    if (!rec) return null;
    // Marks made before an add-on reload. The session's other tabs are noted as its own, which tabs from before 1.2.0
    // weren't; a tab arrived is still deciding about is left to it.
    for (const windowId of rec.windows) {
      for (const tab of await api.tabs.query({ windowId }).catch(() => [])) {
        if (outside.has(tab.id)) continue;
        if (await api.sessions.getTabValue?.(tab.id, OUTSIDE_KEY)?.catch(() => undefined)) outside.add(tab.id);
        else if (ownWindow(rec, windowId) && !outside.has(tab.id)) stamp(rec, [tab.id]);
      }
    }
    if (records.has(sessionId)) return records.get(sessionId);
    register(rec);
    onLoaded(sessionId);
    return rec;
  }

  async function find(sessionId) {
    const rec = records.get(sessionId);
    if (!rec) {
      if (!recovering.has(sessionId)) recovering.set(sessionId, recover(sessionId).finally(() => recovering.delete(sessionId)));
      return recovering.get(sessionId);
    }
    if (await api.windows.get(rec.main).then(() => true, () => false)) return rec;
    records.delete(sessionId);
    onWindowsChanged();
    return null;
  }

  // Firefox ignores focused: false and focuses the new window, so the user's window gets focus back.
  // Windows open one at a time, so no session mistakes another session's new window for the user's.
  function openWindow() {
    const opened = opening.then(async () => {
      const previous = await api.windows.getLastFocused().catch(() => null);
      const win = await ownOpen(api.windows.create({ url: "about:blank", focused: false }), (w) => (w.tabs ?? []).map((t) => t.id));
      if (previous?.focused) await api.windows.update(previous.id, { focused: true }).catch(() => {});
      return win;
    });
    opening = opened.catch(() => {});
    return opened;
  }

  async function create(sessionId) {
    const rec = newRecord(sessionId);
    rec.grouped = await grouped;
    let tabIds;
    if (rec.grouped) {
      const popupOfSession = (windowId) => [...records.values()].some((r) => r.main !== windowId && r.windows.has(windowId));
      let win = await api.windows.getLastFocused({ windowTypes: ["normal"] });
      if (popupOfSession(win.id)) win = (await api.windows.getAll({ windowTypes: ["normal"] })).find((w) => !popupOfSession(w.id));
      if (!win) throw new Error("There is no window for this session's tab: every open window belongs to another Claude session.");
      const tab = await ownOpen(api.tabs.create({ windowId: win.id, url: "about:blank", active: false }), (t) => [t.id]);
      rec.main = win.id;
      tabIds = [tab.id];
    } else {
      const win = await openWindow();
      rec.main = win.id;
      tabIds = win.tabs.map((t) => t.id);
    }
    rec.windows.add(rec.main);
    if (!(await joinGroup(rec, tabIds)) && rec.grouped) {
      await api.tabs.remove(tabIds).catch(() => {});
      throw new Error(NEEDS_GROUPS_MESSAGE);
    }
    register(rec);
    if (!rec.grouped) stamp(rec, tabIds);
    await persist(rec, rec.main).catch(() => {});
    await applyLabel(rec);
    onLoaded(sessionId);
    return rec;
  }

  function recordOfTab(tab) {
    for (const rec of records.values()) if (owns(rec, tab)) return rec;
    return null;
  }

  return {
    async context(sessionId, { createIfEmpty = false } = {}) {
      let rec = await find(sessionId);
      if (!rec) {
        if (!createIfEmpty) return null;
        rec = records.get(sessionId);
      }
      if (!rec) {
        if (!creating.has(sessionId)) creating.set(sessionId, create(sessionId).finally(() => creating.delete(sessionId)));
        rec = await creating.get(sessionId);
      }
      const tabs = await tabsOf(rec);
      rec.known = new Set(tabs.map((t) => t.id));
      return { availableTabs: tabs.map((t) => ({ tabId: t.id, title: titleOf(t), url: shownAddress(t.url) })), windowId: rec.main };
    },

    async createTab(sessionId) {
      const rec = await find(sessionId);
      if (!rec) throw new Error(NO_SESSION_MESSAGE);
      const tab = await ownOpen(api.tabs.create({ windowId: rec.main, url: "about:blank", active: !rec.grouped }), (t) => [t.id]);
      if (!(await joinGroup(rec, [tab.id])) && rec.grouped) {
        await api.tabs.remove(tab.id).catch(() => {});
        throw new Error("The new tab could not join this session's tab group.");
      }
      if (!rec.grouped) stamp(rec, [tab.id]);
      return tab;
    },

    async ownedTab(sessionId, tabId) {
      const rec = await find(sessionId);
      if (!rec) throw new Error(NO_SESSION_MESSAGE);
      const tab = await api.tabs.get(tabId).catch(() => null);
      if (tab && owns(rec, tab)) return tab;
      const valid = (await tabsOf(rec)).map((t) => t.id);
      throw new Error(`Tab ${tabId} is not in this session's ${rec.grouped ? "tab group" : "window"}. Valid tab IDs: ${valid.join(", ") || "none"}`);
    },

    // A grouped session's tabs sit in the user's window, where switching tabs would take the user's view.
    async activate(tab) {
      if (!tab.active && !recordOfTab(tab)?.grouped) await api.tabs.update(tab.id, { active: true }).catch(() => {});
    },

    // A session page that opens a tab keeps it in the session's window and group; one that opens a popup
    // gets a fresh single-tab window, which joins the session. Tabs in other windows never do.
    // openerId names the opening tab when Firefox gave the tab no openerTabId, as it does for a popup window.
    async adoptOpened(tab, openerId = tab.openerTabId) {
      if (openerId == null) return;
      const opener = await api.tabs.get(openerId).catch(() => null);
      const rec = opener && recordOfTab(opener);
      if (!rec) return;
      if (rec.windows.has(tab.windowId)) {
        if (ownWindow(rec, tab.windowId)) stamp(rec, [tab.id]);
        if (tab.windowId === rec.main) await joinGroup(rec, [tab.id]);
        return;
      }
      if ((await api.tabs.query({ windowId: tab.windowId })).length !== 1) return;
      rec.windows.add(tab.windowId);
      stamp(rec, [tab.id]);
      onWindowsChanged();
      await persist(rec, tab.windowId).catch(() => {});
    },

    // For tabs.onCreated, before anything else looks at the tab. A tab that appears in a session's own window is Claude's
    // when a page of Claude's opened it (Firefox names the opener) or the add-on did. Any other, such as a link from another program
    // that Firefox put in the window used last, or a tab the user opened there, is the user's. It is marked at once, before
    // anything is awaited, so that no check counts it as Claude's even for a moment, and unmarked if the add-on turns out to
    // have opened it. Resolves to true for a tab that stays marked, which the caller moves to the user's window.
    //
    // A closed tab that Firefox reopens has no opener either. It goes back to whoever had it: to Claude when its stored
    // value names the session whose window it reopened in, and otherwise to the user.
    //
    // After an add-on reload, a session isn't loaded until its next call, and the window's stored value is the only sign
    // that it is Claude's. So every tab that may be such a stranger is marked in memory at once, and the mark is dropped
    // when its window turns out to be no session's.
    arrived(tab) {
      const pageOpened = tab.openerTabId != null && !outside.has(tab.openerTabId);
      if (pageOpened || ours.delete(tab.id)) return Promise.resolve(false);
      // The stored value is read before anything else can write one, so only a value Firefox restored counts.
      const stamped = api.sessions.getTabValue?.(tab.id, OWNED_KEY)?.catch(() => undefined);
      if (sessionOfWindow(tab.windowId)) mark(tab.id);
      else outside.add(tab.id);
      return (async () => {
        await Promise.all([...pending]);
        if (ours.delete(tab.id)) {
          unmark(tab.id);
          return false;
        }
        if (!outside.has(tab.id)) return false;
        const owner = await storedSessionOf(tab.windowId);
        if (owner == null) {
          outside.delete(tab.id);
          return false;
        }
        if (owner === (await stamped)) {
          unmark(tab.id);
          return false;
        }
        mark(tab.id);
        api.sessions.removeTabValue?.(tab.id, OWNED_KEY)?.catch(() => {});
        return true;
      })();
    },

    // For tabs.onAttached. A marked tab stays marked in memory after it is moved out, since a check that read the tab a
    // moment before the move would otherwise see it in Claude's window and unmarked. The stored mark is only for a tab still
    // in Claude's window, so it goes. Dragging the tab into a session's window hands it over, like any other tab, and a
    // tab of Claude's moved out of its windows is no longer noted as Claude's.
    attached(tabId, windowId) {
      const rec = sessionOfWindow(windowId);
      if (rec) {
        if (outside.has(tabId)) unmark(tabId);
        stamp(rec, [tabId]);
        return;
      }
      api.sessions.removeTabValue?.(tabId, OWNED_KEY)?.catch(() => {});
      if (outside.has(tabId)) api.sessions.removeTabValue?.(tabId, OUTSIDE_KEY)?.catch(() => {});
    },

    removed(tabId) {
      outside.delete(tabId);
      ours.delete(tabId);
    },

    isOutside: (tabId) => outside.has(tabId),

    isSessionWindow: (windowId) => sessionOfWindow(windowId) != null,

    isSessionWindowStored,

    // Only sessions a call has loaded count, so windows restored from a session that ended without session_closed stay inert.
    async sessionOfTab(tab) {
      return recordOfTab(tab)?.id ?? null;
    },

    async sharesUserWindow(tab) {
      const rec = recordOfTab(tab);
      return Boolean(rec?.grouped) && tab.windowId === rec.main;
    },

    async sessionTabs(sessionId) {
      const rec = await find(sessionId);
      return rec ? tabsOf(rec) : [];
    },

    async isStopped(sessionId) {
      return (await find(sessionId))?.stopped ?? false;
    },

    async setStopped(sessionId, stopped) {
      const rec = await find(sessionId);
      if (!rec) return;
      rec.stopped = stopped;
      if (!stopped) rec.status = "idle";
      for (const windowId of rec.windows) await persist(rec, windowId).catch(() => {});
      await applyLabel(rec);
    },

    async setStatus(sessionId, status) {
      const rec = records.get(sessionId);
      if (!rec || rec.status === status) return;
      rec.status = status;
      await applyLabel(rec);
    },

    async tabChanges(sessionId) {
      const rec = records.get(sessionId);
      if (!rec) return "";
      const tabs = await tabsOf(rec);
      const before = rec.known ?? new Set(tabs.map((t) => t.id));
      rec.known = new Set(tabs.map((t) => t.id));
      const opened = tabs.filter((t) => !before.has(t.id)).map((t) => `opened ${t.id} ${JSON.stringify(titleOf(t) ?? "")} ${shownAddress(t.url)}`);
      const closed = [...before].filter((id) => !rec.known.has(id)).map((id) => `closed ${id}`);
      return opened.length || closed.length ? `Tabs changed: ${[...opened, ...closed].join("; ")}` : "";
    },

    // Resolves to the tabs of popup windows that left the session with its main window.
    async windowRemoved(windowId) {
      const popups = [];
      for (const rec of [...records.values()]) {
        if (rec.main === windowId) {
          records.delete(rec.id);
          for (const id of rec.windows) if (id !== windowId) popups.push(id);
        } else rec.windows.delete(windowId);
      }
      onWindowsChanged();
      for (const id of popups) api.sessions.removeWindowValue(id, KEY).catch(() => {});
      const lists = await Promise.all(popups.map((id) => api.tabs.query({ windowId: id }).catch(() => [])));
      return lists.flat();
    },

    async close(sessionId) {
      await Promise.all([creating.get(sessionId), recovering.get(sessionId)].map((pending) => pending?.catch(() => {})));
      const rec = records.get(sessionId) ?? (await scan(sessionId));
      if (!rec) return [];
      const tabs = await tabsOf(rec).catch(() => []);
      for (const windowId of rec.windows) await api.sessions.removeWindowValue(windowId, keyOf(rec, windowId)).catch(() => {});
      // The window is the user's now, and a later session with the same ID mustn't take a reopened tab from it.
      for (const tab of tabs) api.sessions.removeTabValue?.(tab.id, OWNED_KEY)?.catch(() => {});
      records.delete(sessionId);
      onWindowsChanged();
      if (rec.grouped) {
        const inGroup = tabs.filter((t) => t.windowId === rec.main).map((t) => t.id);
        if (inGroup.length) await groupCall(() => api.tabs.ungroup(inGroup)).catch(() => {});
      } else {
        await api.windows.update(rec.main, { titlePreface: "" }).catch(() => {});
        if (rec.groupId != null) await groupCall(() => api.tabGroups.update(rec.groupId, { title: "" })).catch(() => {});
      }
      return tabs;
    },
  };
}
