// Moves tabs that appear in a session's window without Claude opening them to the user's own window. Firefox opens a link
// clicked in another program in the window used last, which can be Claude's, and every tab there would otherwise be
// Claude's. sessions.arrived marks such a tab first, so nothing counts it as Claude's while it is moved.
export function createStrays({ api, sessions }) {
  // Windows the user focused, most recent first. Session windows are left out.
  const recent = [];

  function focused(windowId) {
    if (windowId == null || windowId < 0 || sessions.isSessionWindow(windowId)) return;
    const at = recent.indexOf(windowId);
    if (at >= 0) recent.splice(at, 1);
    recent.unshift(windowId);
  }

  // The normal window of the user's used last, or any of theirs. A private tab can only go to a private window. A session
  // window that isn't loaded yet, after an add-on reload, is left out too.
  async function targetFor(tab) {
    const fits = (win) => Boolean(win.incognito) === Boolean(tab.incognito);
    const all = [];
    for (const win of (await api.windows.getAll({ windowTypes: ["normal"] })).filter(fits)) {
      if (!(await sessions.isSessionWindowStored(win.id))) all.push(win);
    }
    for (const id of recent) {
      const win = all.find((w) => w.id === id);
      if (win) return win;
    }
    return all[0] ?? null;
  }

  async function moveOut(tab) {
    const target = await targetFor(tab);
    if (!target) {
      await api.windows.create({ tabId: tab.id, focused: true });
      return;
    }
    await api.tabs.move(tab.id, { windowId: target.id, index: -1 });
    // The user just asked for this page, so it is shown.
    await api.tabs.update(tab.id, { active: true });
    await api.windows.update(target.id, { focused: true });
  }

  return {
    focused,
    // Resolves to true when the tab was the user's and was moved, or could not be. A tab that can't be moved stays marked:
    // Claude can't use it, and tabs_context doesn't list it.
    async created(tab) {
      if (!(await sessions.arrived(tab))) return false;
      await moveOut(tab).catch(() => {});
      return true;
    },
    install() {
      api.windows.onFocusChanged.addListener(focused);
      // Until the user focuses a window, the one focused when the add-on started counts as used last.
      api.windows.getLastFocused({ windowTypes: ["normal"] }).then((win) => {
        if (!recent.includes(win.id) && !sessions.isSessionWindow(win.id)) recent.push(win.id);
      }).catch(() => {});
      api.tabs.onAttached.addListener((tabId, { newWindowId }) => sessions.attached(tabId, newWindowId));
      api.tabs.onRemoved.addListener((tabId) => sessions.removed(tabId));
    },
  };
}
