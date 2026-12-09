export function createPresence({ api, content, sessions, stops }) {
  const marked = new Set();
  // Tabs where confirm() answers OK for the action now running; everywhere else it answers Cancel.
  const confirming = new Set();
  const dialogArgs = (tabId, on) => ({ on, confirm: on && confirming.has(tabId) });

  // Every frame of the tab hears this before the action starts, since a page answers confirm() on the spot.
  // Frames that load meanwhile ask for it themselves (dialogsEnabled).
  async function tellFrames(tab) {
    const args = JSON.stringify(dialogArgs(tab.id, (await stateOf(tab)) === "active"));
    const code = `void globalThis.__cf?.dialogs?.enable(${args});`;
    await api.tabs.executeScript(tab.id, { code, allFrames: true, matchAboutBlank: true, runAt: "document_start" })
      .catch(() => api.tabs.sendMessage(tab.id, { op: "dialogs.enable", args: JSON.parse(args) }))
      .catch(() => {});
  }

  async function stateOf(tab) {
    const sessionId = await sessions.sessionOfTab(tab);
    if (!sessionId) return null;
    await stops.ready;
    return stops.has(sessionId) ? "stopped" : "active";
  }

  // Tabs outside sessions are only messaged when they need clearing, so ordinary browsing costs nothing.
  async function refreshTab(tab) {
    const state = await stateOf(tab);
    if (!state && !marked.has(tab.id)) return;
    if (state) marked.add(tab.id);
    else marked.delete(tab.id);
    await content.call(tab.id, 0, "indicator.session", { state }).catch(() => {});
    await api.tabs.sendMessage(tab.id, { op: "dialogs.enable", args: dialogArgs(tab.id, state === "active") }).catch(() => {});
  }

  async function refreshTabs(tabs) {
    await Promise.all(tabs.map((tab) => refreshTab(tab).catch(() => {})));
  }

  return {
    refreshTab,
    refreshTabs,
    // Resolves to the dialog settings for a page in the tab: whether its dialogs are answered for Claude, and how confirm() is.
    async dialogsEnabled(tab) {
      const on = (await stateOf(tab)) === "active";
      if (on) marked.add(tab.id);
      return dialogArgs(tab.id, on);
    },
    // Runs fn with confirm() answering OK in the tab, and Cancel again once fn settles, whether it succeeds, fails or is stopped.
    async confirmingDuring(tab, fn) {
      confirming.add(tab.id);
      try {
        await tellFrames(tab);
        return await fn();
      } finally {
        confirming.delete(tab.id);
        await tellFrames(tab);
      }
    },
    async stateFor(tab) {
      const state = await stateOf(tab);
      if (state) marked.add(tab.id);
      return state;
    },
    async refreshSession(sessionId) {
      await refreshTabs(await sessions.sessionTabs(sessionId));
    },
    install() {
      api.tabs.onUpdated.addListener((tabId, info, tab) => {
        if (info.status === "complete" || "groupId" in info) refreshTab(tab).catch(() => {});
      });
      api.tabs.onAttached.addListener((tabId) => {
        api.tabs.get(tabId).then(refreshTab).catch(() => {});
      });
      api.tabs.onRemoved.addListener((tabId) => {
        marked.delete(tabId);
        confirming.delete(tabId);
      });
    },
  };
}
