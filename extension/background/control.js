export const STOPPED_MESSAGE = "The user pressed Stop in Firefox. Stop using the browser and ask the user how to continue. Browser calls fail until they press Resume.";
export const IDLE_AFTER_MS = 20_000;

// stops holds which sessions are stopped (see stops.js); sessions only shows it in the window or tab group label.
export function createControl({ sessions, stops, onChange = async () => {}, onClosed = async () => {}, idleAfterMs = IDLE_AFTER_MS }) {
  if (!stops) throw new Error("createControl needs the stop store");
  const controllers = new Map();
  const running = new Map();
  const idleTimers = new Map();

  function controllerOf(sessionId) {
    let controller = controllers.get(sessionId);
    if (!controller) controllers.set(sessionId, (controller = new AbortController()));
    return controller;
  }

  function begin(sessionId) {
    running.set(sessionId, (running.get(sessionId) ?? 0) + 1);
    clearTimeout(idleTimers.get(sessionId));
    idleTimers.delete(sessionId);
    sessions.setStatus(sessionId, "busy").catch(() => {});
  }

  function end(sessionId) {
    const left = (running.get(sessionId) ?? 1) - 1;
    if (left > 0) {
      running.set(sessionId, left);
      return;
    }
    running.delete(sessionId);
    idleTimers.set(sessionId, setTimeout(() => {
      idleTimers.delete(sessionId);
      sessions.setStatus(sessionId, "idle").catch(() => {});
    }, idleAfterMs));
  }

  return {
    // The call's own work may continue after Stop, but its result is never delivered.
    async run(sessionId, fn) {
      // Taken before the lookup, so a Stop that lands during it aborts this signal.
      const { signal } = controllerOf(sessionId);
      await stops.ready;
      if (stops.has(sessionId) || signal.aborted) throw new Error(STOPPED_MESSAGE);
      begin(sessionId);
      try {
        return await new Promise((resolve, reject) => {
          const onAbort = () => reject(new Error(STOPPED_MESSAGE));
          signal.addEventListener("abort", onAbort, { once: true });
          Promise.resolve()
            .then(() => fn(signal))
            .then(resolve, reject)
            .finally(() => signal.removeEventListener("abort", onAbort));
        });
      } finally {
        end(sessionId);
      }
    },

    isStopped: (sessionId) => stops.has(sessionId),

    // labels: false leaves the session's windows alone, for a session not yet allowed, whose windows must not be loaded.
    async stop(sessionId, { labels = true } = {}) {
      const saved = stops.add(sessionId);
      controllers.get(sessionId)?.abort();
      controllers.delete(sessionId);
      if (labels) await sessions.setStopped(sessionId, true).catch(() => {});
      await saved;
      await onChange(sessionId);
    },

    async resume(sessionId, { labels = true } = {}) {
      const saved = stops.delete(sessionId);
      if (labels) await sessions.setStopped(sessionId, false).catch(() => {});
      await saved;
      await onChange(sessionId);
    },

    async close(sessionId) {
      const tabs = await sessions.close(sessionId).catch(() => []);
      controllers.get(sessionId)?.abort();
      controllers.delete(sessionId);
      clearTimeout(idleTimers.get(sessionId));
      idleTimers.delete(sessionId);
      running.delete(sessionId);
      await stops.delete(sessionId);
      await onClosed(tabs);
    },
  };
}
