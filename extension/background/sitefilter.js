const MAX_NOTES = 10;

// Cancels page and frame loads to refused sites in tabs that belong to a Claude session, before the request is sent.
// A tab counts as the session's when the session owns it or the tab that opened it, since a tab or popup a session page
// opens is only adopted after its first request starts.
export function createSiteFilter({ api, policy, sessions }) {
  const notes = new Map();
  // Tabs that a page opened, and the tab that opened each. Firefox gives a popup window's tab no openerTabId,
  // but reports where it came from before its first request.
  const sources = new Map();

  async function sessionOf(tabId) {
    const tab = await api.tabs.get(tabId);
    const own = await sessions.sessionOfTab(tab);
    const openerId = tab.openerTabId ?? sources.get(tabId);
    if (own || openerId == null) return own;
    const opener = await api.tabs.get(openerId).catch(() => null);
    return opener ? sessions.sessionOfTab(opener) : null;
  }

  function note(sessionId, text) {
    const list = notes.get(sessionId) ?? [];
    if (!list.includes(text)) list.push(text);
    if (list.length > MAX_NOTES) list.splice(0, list.length - MAX_NOTES);
    notes.set(sessionId, list);
  }

  async function judge(details) {
    await policy.ready;
    const reason = policy.refusal(details.url);
    if (!reason) return {};
    const sessionId = await sessionOf(details.tabId);
    if (!sessionId) return {};
    const what = details.type === "main_frame" ? "a page load" : details.type === "object" ? "an embedded object" : "a frame";
    note(sessionId, `Tab ${details.tabId}: ${what} was blocked before it was sent: ${reason}.`);
    return { cancel: true };
  }

  function onBeforeRequest(details) {
    // Loads that aren't in a tab, and every load while nothing can be refused, cost nothing.
    if (details.tabId < 0 || policy.open) return {};
    // A listener that fails would let the request through, so a failure cancels it, but only in a session's tab.
    return judge(details).catch(() => sessionOf(details.tabId).then((own) => (own ? { cancel: true } : {}), () => ({})));
  }

  return {
    install() {
      api.webRequest.onBeforeRequest.addListener(onBeforeRequest, { urls: ["http://*/*", "https://*/*"], types: ["main_frame", "sub_frame", "object"] }, ["blocking"]);
      api.tabs.onRemoved.addListener((tabId) => sources.delete(tabId));
    },
    onBeforeRequest,
    // From webNavigation.onCreatedNavigationTarget.
    opened(tabId, sourceTabId) {
      sources.set(tabId, sourceTabId);
    },
    // The session's blocked loads since the last call, as lines for Claude.
    take(sessionId) {
      const list = notes.get(sessionId) ?? [];
      notes.delete(sessionId);
      return list;
    },
    forget(sessionId) {
      notes.delete(sessionId);
    },
    // Why Claude may not use the tab, or null. Covers what the request filter can't: a page or frame that loaded before its
    // site was listed, or before the tab joined the session.
    async refusalFor(tab) {
      await policy.ready;
      const top = policy.refusal(tab.url);
      if (top) return top;
      const frames = await api.webNavigation.getAllFrames({ tabId: tab.id }).catch(() => null);
      if (!frames) return policy.open ? null : "its frames could not be checked";
      for (const frame of frames) {
        const reason = policy.refusal(frame.url);
        if (reason) return `it holds a frame from a site Claude may not use (${reason})`;
      }
      return null;
    },
  };
}
