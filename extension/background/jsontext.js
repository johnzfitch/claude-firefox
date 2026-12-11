// Firefox opens JSON in its own viewer, a page no add-on may run in. In Claude's tabs only, a JSON response is marked as
// plain text before Firefox sees it, so the page stays readable; the user's own tabs keep the viewer.
// The viewer also opens JSON Lines under four types (checked in Nightly on 2026-12-10, .baseline/probe-jsonl.txt); other
// spellings are shown as text or downloaded, so they are left alone.
const JSON_TYPE = /^\s*(application\/json|text\/json|application\/[\w.+-]+\+json|application\/jsonl|application\/x-ndjson|application\/jsonlines|text\/jsonl)\s*(;|$)/i;

export function asPlainText(headers) {
  const type = headers.find((h) => h.name.toLowerCase() === "content-type");
  if (!type || !JSON_TYPE.test(type.value ?? "")) return null;
  // A download stays a download.
  if (headers.some((h) => h.name.toLowerCase() === "content-disposition" && /^\s*attachment/i.test(h.value ?? ""))) return null;
  const charset = /;\s*charset=([^;]+)/i.exec(type.value)?.[1]?.trim();
  return headers.map((h) => (h === type ? { name: h.name, value: `text/plain; charset=${charset || "utf-8"}` } : h));
}

export function createJsonText({ api, owners }) {
  // Every top-level load in every tab passes through here, so a response that isn't JSON is answered at once, without
  // a promise; only a JSON one waits to learn whose tab it is.
  function onHeadersReceived({ tabId, responseHeaders }) {
    if (tabId < 0 || !responseHeaders) return {};
    const replaced = asPlainText(responseHeaders);
    if (!replaced) return {};
    return Promise.resolve()
      .then(() => owners.sessionOf(tabId))
      .then((owner) => (owner ? { responseHeaders: replaced } : {}), () => ({}));
  }
  return {
    onHeadersReceived,
    install() {
      api.webRequest.onHeadersReceived.addListener(onHeadersReceived, { urls: ["http://*/*", "https://*/*"], types: ["main_frame"] }, ["blocking", "responseHeaders"]);
    },
  };
}
