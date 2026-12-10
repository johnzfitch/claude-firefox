import { tagOf } from "./sessions.js";

export const APPROVAL_PAGE = "approve/approve.html";
// More would let a program that keeps starting sessions bury the user in prompts.
export const MAX_WAITING = 3;
export const WAITING_MESSAGE = "This session is waiting for the user to allow it in Firefox, where a window asking them has opened. Ask the user to press Allow there, then call tabs_context again.";
export const DENIED_MESSAGE = "The user did not allow this session in Firefox. Don't use the browser in this session; ask the user how to continue. A new Claude Code session asks again.";
export const TOO_MANY_MESSAGE = `${MAX_WAITING} sessions are already waiting for the user to allow them in Firefox. Ask the user to answer those first, then try again.`;

// Every session must be allowed in Firefox, by a click only the user can make, before any of its calls run.
// Decisions are kept in memory only: a session ID can be read from disk, so a decision must not outlive the connection it was made for.
export function createApproval({ api }) {
  const pageUrl = api.runtime.getURL(APPROVAL_PAGE);
  const state = new Map();
  const queue = [];
  // The session whose prompt is open, or being opened.
  let prompt = null;

  function settle(sessionId, decision) {
    if (state.get(sessionId) === "waiting") state.set(sessionId, decision);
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

  return {
    pageUrl,

    // Throws unless the session is allowed. Synchronous, so nothing can run between the check and the call.
    check(sessionId) {
      const current = state.get(sessionId);
      if (current === "allowed") return;
      if (current === "denied") throw new Error(DENIED_MESSAGE);
      if (current === "waiting") throw new Error(WAITING_MESSAGE);
      if ([...state.values()].filter((s) => s === "waiting").length >= MAX_WAITING) throw new Error(TOO_MANY_MESSAGE);
      state.set(sessionId, "waiting");
      queue.push(sessionId);
      showNext();
      throw new Error(WAITING_MESSAGE);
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
      state.delete(sessionId);
      const queued = queue.indexOf(sessionId);
      if (queued >= 0) queue.splice(queued, 1);
      if (prompt?.sessionId === sessionId) closePrompt();
    },

    // When the native host goes away its replacement knows no session, so every session must be allowed again.
    forgetAll() {
      state.clear();
      queue.length = 0;
      if (prompt) closePrompt();
    },
  };
}
