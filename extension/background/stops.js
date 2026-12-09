export const STOPS_KEY = "stoppedSessions";
// IDs of sessions that ended while stopped stay in the list, so it keeps only the most recent.
export const MAX_STOPS = 200;

// The sessions the user stopped, kept in the add-on's storage so a Stop outlives the session's windows and an add-on reload.
// A Stop is removed by Resume, or when the session's connection ends.
export function createStops(storage) {
  const ids = new Set();
  const removedEarly = new Set();
  let loaded = false;
  const ready = Promise.resolve()
    .then(() => storage.get(STOPS_KEY))
    .then((value) => {
      const stored = Array.isArray(value?.[STOPS_KEY]) ? value[STOPS_KEY] : [];
      const added = [...ids];
      ids.clear();
      for (const id of [...stored, ...added]) if (typeof id === "string" && !removedEarly.has(id)) ids.add(id);
    })
    .catch(() => {})
    .finally(() => { loaded = true; });
  let writing = Promise.resolve();

  const save = () => {
    writing = writing.then(() => ready).then(() => storage.set({ [STOPS_KEY]: [...ids].slice(-MAX_STOPS) })).catch(() => {});
    return writing;
  };

  return {
    ready,
    has: (id) => ids.has(id),
    // The change is visible to has() at once; the promise settles once it is written.
    add(id) {
      removedEarly.delete(id);
      ids.delete(id);
      ids.add(id);
      while (ids.size > MAX_STOPS) ids.delete(ids.values().next().value);
      return save();
    },
    delete(id) {
      if (!loaded) removedEarly.add(id);
      if (!ids.delete(id) && loaded) return writing;
      return save();
    },
  };
}
