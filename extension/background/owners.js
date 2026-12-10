// Which session a tab belongs to, by tab id, for events that carry no window: web requests, navigations and content-script
// messages. A tab counts as the session's when the session owns it or the tab that opened it, since a tab or popup a session
// page opens is only adopted after its first request starts.
//
// Answers are cached, since this runs for every request in every tab. The cache forgets a tab when it moves, changes group
// or closes, and forgets everything when a session gains or loses windows (reset, from sessions.js).
export function createOwners({ api, sessions }) {
  const cache = new Map();
  // Tabs that a page opened, and the tab that opened each. Firefox gives a popup window's tab no openerTabId,
  // but reports where it came from (webNavigation.onCreatedNavigationTarget) before its first request.
  const sources = new Map();

  async function lookup(tabId) {
    const tab = await api.tabs.get(tabId);
    // A tab in Claude's window that is the user's (sessions.arrived) isn't Claude's through its opener either.
    if (sessions.isOutside?.(tabId)) return null;
    const own = await sessions.sessionOfTab(tab);
    const openerId = tab.openerTabId ?? sources.get(tabId);
    if (own || openerId == null) return own;
    const opener = await api.tabs.get(openerId).catch(() => null);
    return opener ? sessions.sessionOfTab(opener) : null;
  }

  function sessionOf(tabId) {
    if (!cache.has(tabId)) {
      // A lookup that failed, for a tab that is gone or not yet listed, isn't remembered.
      const answer = lookup(tabId).catch(() => {
        if (cache.get(tabId) === answer) cache.delete(tabId);
        return null;
      });
      cache.set(tabId, answer);
    }
    return cache.get(tabId);
  }

  const forget = (tabId) => cache.delete(tabId);

  return {
    // Resolves to the session's ID, or null.
    sessionOf,
    forget,
    opened(tabId, sourceTabId) {
      sources.set(tabId, sourceTabId);
      forget(tabId);
    },
    reset() {
      cache.clear();
    },
    install() {
      api.tabs.onAttached.addListener(forget);
      api.tabs.onDetached.addListener(forget);
      api.tabs.onUpdated.addListener((tabId, info) => { if ("groupId" in info) forget(tabId); });
      api.tabs.onRemoved.addListener((tabId) => {
        forget(tabId);
        sources.delete(tabId);
      });
    },
  };
}
