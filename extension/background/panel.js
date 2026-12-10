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
    await Promise.all(approval.known().filter(([, decision]) => decision !== "denied").map(([sessionId, decision]) => control.stop(sessionId, labelsFor(decision))));
  }

  // A session not yet allowed may share its ID with windows restored from an earlier run; labelling them would load them.
  const labelsFor = (decision) => ({ labels: decision === "allowed" });

  return {
    pageUrl,
    stopAll,
    // Resolves to the panel's new state, or null for any other sender.
    async handle(msg, sender) {
      if (!fromPanel(sender)) return null;
      const known = new Map(approval.known());
      if (msg.type === "panel.stopAll") await stopAll();
      else if (msg.type === "panel.allow" || msg.type === "panel.deny") {
        // Only a session still waiting can be answered here.
        if (known.get(msg.sessionId) === "waiting") await approval.answer(msg.sessionId, msg.type === "panel.allow");
      }
      else if (msg.type === "panel.stop" || msg.type === "panel.resume") {
        // A session that has since ended is left alone.
        const decision = known.get(msg.sessionId);
        if (decision) await (msg.type === "panel.stop" ? control.stop(msg.sessionId, labelsFor(decision)) : control.resume(msg.sessionId, labelsFor(decision)));
      } else if (msg.type !== "panel.state") return null;
      return { sessions: state() };
    },
  };
}
