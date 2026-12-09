import { tagOf } from "./sessions.js";

export const PANEL_PAGE = "panel/panel.html";

// The toolbar button's panel, and the keyboard shortcut: the Stop that works on any tab, including blank and restricted ones.
export function createPanel({ api, approval, control }) {
  const pageUrl = api.runtime.getURL(PANEL_PAGE);

  // Only the panel page itself may use these.
  const fromPanel = (sender) => sender?.id === api.runtime.id && (sender.frameId ?? 0) === 0 && String(sender.url ?? "").split("#")[0] === pageUrl;

  function state() {
    return approval.known().map(([sessionId, decision]) => ({ sessionId, tag: tagOf(sessionId), decision, stopped: control.isStopped(sessionId) }));
  }

  // Waiting sessions are stopped too, so allowing one later doesn't let it run before the user resumes it.
  async function stopAll() {
    await Promise.all(approval.known().filter(([, decision]) => decision !== "denied").map(([sessionId]) => control.stop(sessionId)));
  }

  return {
    pageUrl,
    stopAll,
    // Resolves to the panel's new state, or null for any other sender.
    async handle(msg, sender) {
      if (!fromPanel(sender)) return null;
      const known = new Set(approval.known().map(([sessionId]) => sessionId));
      if (msg.type === "panel.stopAll") await stopAll();
      else if (msg.type === "panel.stop" || msg.type === "panel.resume") {
        // A session that has since ended is left alone.
        if (known.has(msg.sessionId)) await (msg.type === "panel.stop" ? control.stop(msg.sessionId) : control.resume(msg.sessionId));
      } else if (msg.type !== "panel.state") return null;
      return { sessions: state() };
    },
  };
}
