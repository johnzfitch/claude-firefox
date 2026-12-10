import { tagOf } from "./sessions.js";

export const APPROVAL_PAGE = "approve/approve.html";
// More would let a program that keeps starting sessions bury the user in prompts.
export const MAX_WAITING = 3;
// How long tabs_context waits for the user's answer. The bridge gives up on a call after 30 s, so this leaves time to reply.
export const WAIT_MS = 20_000;
// tabs_context calls one session may have waiting at once.
export const MAX_HELD = 4;
export const WAITING_MESSAGE = "This session is waiting for the user to allow it in Firefox: a window asking them has opened, and the Claude button on Firefox's toolbar lists it too. Call tabs_context, which waits up to 20 s for their answer. If it is still waiting after three tries, ask the user to allow it.";
export const DENIED_MESSAGE = "The user did not allow this session in Firefox. Don't use the browser in this session; ask the user how to continue. A new Claude Code session asks again.";
export const TOO_MANY_MESSAGE = `${MAX_WAITING} sessions are already waiting for the user to allow them in Firefox. Ask the user to answer those first, then try again.`;
export const ENDED_MESSAGE = "This session's connection ended before the user answered in Firefox.";

// Every session must be allowed in Firefox, by a click only the user can make, before any of its calls run.
// Decisions are kept in memory only: a session ID can be read from disk, so a decision must not outlive the connection it was made for.
// waitMs is for tests.
export function createApproval({ api, waitMs = WAIT_MS }) {
  const pageUrl = api.runtime.getURL(APPROVAL_PAGE);
  const state = new Map();
  const queue = [];
  // sessionId → the tabs_context calls waiting for its answer, each { resolve, timer }.
  const held = new Map();
  // The session whose prompt is open, or being opened.
  let prompt = null;

  // Ends every wait for the session with outcome: "answered", or "gone" when the session is forgotten.
  function release(sessionId, outcome) {
    const waits = held.get(sessionId);
    if (!waits) return;
    held.delete(sessionId);
    for (const wait of waits) {
      clearTimeout(wait.timer);
      wait.resolve(outcome);
    }
  }

  function settle(sessionId, decision) {
    if (state.get(sessionId) !== "waiting") return;
    state.set(sessionId, decision);
    release(sessionId, "answered");
  }

  // Starts asking the user about a session the add-on hasn't seen. Throws when too many are waiting already.
  function ask(sessionId) {
    if ([...state.values()].filter((s) => s === "waiting").length >= MAX_WAITING) throw new Error(TOO_MANY_MESSAGE);
    state.set(sessionId, "waiting");
    queue.push(sessionId);
    showNext();
  }

  function closePrompt() {
    const open = prompt;
    prompt = null;
    open?.window.then((win) => win && api.windows.remove(win.id)).catch(() => {});
    showNext();
  }

  function showNext() {
    if (prompt) return;
    const sessionId = queue.shift();
    if (sessionId === undefined) return;
    const window = api.windows.create({ type: "popup", url: pageUrl, width: 480, height: 400 }).catch(() => null);
    const current = (prompt = { sessionId, window, windowId: null, tabId: null });
    window.then((win) => {
      if (prompt !== current) return;
      if (!win) {
        // No window could be opened, so the session can't be asked about.
        settle(sessionId, "denied");
        closePrompt();
        return;
      }
      current.windowId = win.id;
      current.tabId = win.tabs?.[0]?.id ?? null;
    });
  }

  // Only the prompt page, in the prompt's own tab and not in a frame, may answer it.
  function promptOf(sender) {
    if (!prompt || sender?.id !== api.runtime.id || sender.frameId !== 0) return null;
    if (sender.tab?.id == null || sender.tab.id !== prompt.tabId) return null;
    const url = String(sender.url ?? "").split("#")[0];
    return url === pageUrl ? prompt : null;
  }

  // Firefox lists a closed prompt window among those Ctrl+Shift+T reopens, where it could only say its request is over.
  // Each time that list changes, prompt windows and tabs are taken off it.
  async function forgetClosedPrompts() {
    const isPrompt = (tab) => String(tab?.url ?? "").split("#")[0] === pageUrl;
    for (const entry of await api.sessions.getRecentlyClosed()) {
      if (entry.window?.tabs?.some(isPrompt)) await api.sessions.forgetClosedWindow(entry.window.sessionId).catch(() => {});
      else if (isPrompt(entry.tab)) await api.sessions.forgetClosedTab(entry.tab.windowId, entry.tab.sessionId).catch(() => {});
    }
  }

  return {
    pageUrl,
    forgetClosedPrompts,

    install() {
      api.sessions.onChanged.addListener(() => { forgetClosedPrompts().catch(() => {}); });
      forgetClosedPrompts().catch(() => {});
    },

    // Throws unless the session is allowed. Synchronous, so nothing can run between the check and the call.
    // A session the add-on hasn't seen is asked about, unless askNew is false, as after a wait: then it was forgotten meanwhile.
    check(sessionId, { askNew = true } = {}) {
      const current = state.get(sessionId);
      if (current === "allowed") return;
      if (current === "denied") throw new Error(DENIED_MESSAGE);
      if (current === "waiting") throw new Error(WAITING_MESSAGE);
      if (!askNew) throw new Error(ENDED_MESSAGE);
      ask(sessionId);
      throw new Error(WAITING_MESSAGE);
    },

    // For tabs_context: resolves once the user has answered, at once if they already have. A session the add-on hasn't seen is
    // asked about first, as check does. Resolves to "answered", "timeout" after waitMs or when MAX_HELD calls already wait,
    // or "gone" when the session is forgotten meanwhile. It decides nothing: the caller still runs check.
    wait(sessionId) {
      if (!state.has(sessionId)) ask(sessionId);
      if (state.get(sessionId) !== "waiting") return Promise.resolve("answered");
      const waits = held.get(sessionId) ?? new Set();
      if (waits.size >= MAX_HELD) return Promise.resolve("timeout");
      held.set(sessionId, waits);
      return new Promise((resolve) => {
        const wait = { resolve, timer: null };
        wait.timer = setTimeout(() => {
          waits.delete(wait);
          if (waits.size === 0 && held.get(sessionId) === waits) held.delete(sessionId);
          resolve("timeout");
        }, waitMs);
        waits.add(wait);
      });
    },

    isAllowed: (sessionId) => state.get(sessionId) === "allowed",

    // [sessionId, "waiting" | "allowed" | "denied"] for every session of the current connections.
    known: () => [...state.entries()],

    // What the prompt page shows; null for any other sender. The page can ask before the window's creation has been reported.
    async query(sender) {
      await prompt?.window;
      const open = promptOf(sender);
      return open ? { tag: tagOf(open.sessionId) } : null;
    },

    // Resolves to true when the answer was taken.
    async decide(sender, allow) {
      await prompt?.window;
      const open = promptOf(sender);
      if (!open) return false;
      settle(open.sessionId, allow === true ? "allowed" : "denied");
      closePrompt();
      return true;
    },

    // The toolbar panel's Allow and Deny, for when the prompt window is hidden or was never seen. The panel checks its own
    // sender and takes only the user's clicks. Returns true when the session was waiting and the answer was taken.
    // Its window, if open or opening, is closed; that window is no longer the prompt's by the time its removal is reported.
    answer(sessionId, allow) {
      if (state.get(sessionId) !== "waiting") return false;
      settle(sessionId, allow === true ? "allowed" : "denied");
      const queued = queue.indexOf(sessionId);
      if (queued >= 0) queue.splice(queued, 1);
      if (prompt?.sessionId === sessionId) closePrompt();
      return true;
    },

    // Closing the prompt without answering denies the session, so a program can't reopen it by calling again.
    windowRemoved(windowId) {
      if (!prompt || prompt.windowId !== windowId) return;
      settle(prompt.sessionId, "denied");
      closePrompt();
    },

    forget(sessionId) {
      release(sessionId, "gone");
      state.delete(sessionId);
      const queued = queue.indexOf(sessionId);
      if (queued >= 0) queue.splice(queued, 1);
      if (prompt?.sessionId === sessionId) closePrompt();
    },

    // When the native host goes away its replacement knows no session, so every session must be allowed again.
    forgetAll() {
      for (const sessionId of [...held.keys()]) release(sessionId, "gone");
      state.clear();
      queue.length = 0;
      if (prompt) closePrompt();
    },
  };
}
