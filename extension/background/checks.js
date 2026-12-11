// Human checks: pages and frames that ask for proof that a person is there. Claude doesn't pass them, so the add-on
// refuses Claude's input to them and asks the user. Recognition is best-effort, from what the background already sees,
// and from sightings recorded in Nightly (.baseline/probe-checks*.txt); a check it misses behaves as before.

// A check inside a page is a frame from one of these, shown at a usable size. Plain http is accepted too, which only the
// test profile, mapping these hosts to its fixture server, ever sees.
const PROVIDERS = [
  {
    name: "reCAPTCHA",
    field: "g-recaptcha-response",
    // The checkbox (anchor?size=normal) and the challenge (bframe, hidden until needed). The badge on pages using the
    // score-only or invisible kind is an anchor too, shown at 256x60, but with size=invisible: it has nothing to press.
    matches: (url) => url.hostname === "www.google.com" && /^\/recaptcha\/api2\/(anchor|bframe)$/.test(url.pathname) && url.searchParams.get("size") !== "invisible",
  },
  {
    name: "hCaptcha",
    field: "h-captcha-response",
    // The checkbox and the challenge are the same page, told apart by #frame=.
    matches: (url) => /(^|\.)hcaptcha\.com$/.test(url.hostname) && url.pathname.endsWith("/hcaptcha.html"),
  },
  {
    name: "Cloudflare Turnstile",
    field: "cf-turnstile-response",
    matches: (url) => url.hostname === "challenges.cloudflare.com" && url.pathname.includes("/turnstile/"),
  },
];

export function providerOf(address) {
  let url;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return PROVIDERS.find((provider) => provider.matches(url)) ?? null;
}

// A whole-page check: Cloudflare marks its challenge page with this response header, whatever the page's language.
const WHOLE_PAGE = { header: "cf-mitigated", value: "challenge", name: "Cloudflare" };

// While a whole-page check is shown, a tab takes only the calls that read it, wait on it, or leave it.
const READS = new Set(["read_page", "get_page_text", "find", "read_console_messages", "read_network_requests", "navigate", "tabs_close"]);
const COMPUTER_READS = new Set(["screenshot", "zoom", "wait"]);
export const allowedOnWholePage = (tool, args = {}) => READS.has(tool) || (tool === "computer" && COMPUTER_READS.has(args.action));

// The pill and the taskbar wait until a check has been there this long: Cloudflare's page often passes by itself.
export const HOLD_MS = 3000;

export function wholePageMessage(tool, tabId, name) {
  return `${tool}: tab ${tabId} shows a check that only the user can pass (${name}). Claude can't click, type or scroll here, and the user is asked to pass it. Call computer with action "wait" for up to 30 s; it returns as soon as the check is gone. After three waits, ask the user.`;
}
export function inPageMessage(tool, name) {
  return `${tool}: that is inside a human check (${name}), which only the user can complete. The rest of the page still works. When only the check is left, call computer with action "wait" for up to 30 s; it returns as soon as the check is done. After three waits, ask the user.`;
}
export const inPageNote = (tabId, names) => `Tab ${tabId} has a human check (${names.join(", ")}) that only the user can complete.`;

// The same document, whatever its #fragment.
const sameDocument = (a, b) => String(a ?? "").split("#")[0] === String(b ?? "").split("#")[0];

export function createChecks({ api, content, now = () => Date.now() }) {
  // Each tab's latest top-level response: its address, and whether it was a whole-page check. It marks the page only
  // while the tab shows that address. Commits aren't used for this: Firefox delivers them and the response's headers
  // through different channels, and in CI on Linux the commit sometimes arrived first.
  const latest = new Map();
  // When a check was first found on the tab's current page, and whether the user has been asked about it.
  const seen = new Map();
  const asked = new Set();
  const pills = new Set();

  function forgetPage(tabId) {
    seen.delete(tabId);
    asked.delete(tabId);
  }

  function onHeadersReceived({ tabId, type, url, responseHeaders }) {
    if (tabId < 0 || type !== "main_frame") return;
    const header = (responseHeaders ?? []).find((h) => h.name.toLowerCase() === WHOLE_PAGE.header);
    latest.set(tabId, { url, challenge: Boolean(header) && String(header.value ?? "").trim().toLowerCase() === WHOLE_PAGE.value });
  }

  // A new document in the top frame starts with the plain pill, and the user hasn't been asked about it. Firefox also
  // reports a commit of about:blank in a new tab's top frame, sometimes after the page it went on to load: that one
  // changes nothing.
  function onCommitted({ tabId, frameId, url }) {
    if (frameId !== 0 || url === "about:blank") return;
    pills.delete(tabId);
    forgetPage(tabId);
  }

  // The same document changing its address (history.replaceState, a #fragment) keeps its mark.
  function onSameDocument({ tabId, frameId, url }) {
    if (frameId !== 0 || !latest.has(tabId)) return;
    latest.set(tabId, { ...latest.get(tabId), url });
  }

  function onRemoved(tabId) {
    latest.delete(tabId);
    pills.delete(tabId);
    forgetPage(tabId);
  }

  // The checks in a page's frames: frames from a provider that the page containing them draws at a usable size, and whose
  // provider hasn't yet written its answer into the page. A frame inside a check's frame belongs to the check.
  async function framesOf(tab) {
    const frames = (await api.webNavigation.getAllFrames({ tabId: tab.id }).catch(() => null)) ?? [];
    const candidates = frames.map((frame) => ({ ...frame, provider: providerOf(frame.url) })).filter((frame) => frame.provider && frame.frameId !== 0);
    if (!candidates.length) return { blocked: new Map(), names: [] };
    const byParent = new Map();
    for (const frame of candidates) byParent.set(frame.parentFrameId, [...(byParent.get(frame.parentFrameId) ?? []), frame]);
    const shown = new Map();
    for (const [parent, list] of byParent) {
      const fields = [...new Set(list.map((frame) => frame.provider.field))];
      const seenThere = await content.call(tab.id, parent, "checks.inspect", { frameIds: list.map((frame) => frame.frameId), fields }).catch(() => null);
      if (!seenThere) continue;
      for (const frame of list) {
        if (seenThere.shown.includes(frame.frameId) && !seenThere.answered.includes(frame.provider.field)) shown.set(frame.frameId, frame.provider.name);
      }
    }
    // Frames inside a check's frame are the check's too.
    const blocked = new Map(shown);
    for (let grew = true; grew;) {
      grew = false;
      for (const frame of frames) {
        if (!blocked.has(frame.frameId) && blocked.has(frame.parentFrameId)) {
          blocked.set(frame.frameId, blocked.get(frame.parentFrameId));
          grew = true;
        }
      }
    }
    return { blocked, names: [...new Set(shown.values())] };
  }

  // What the tab holds now: a whole-page check's name, and the frames of checks inside the page.
  async function find(tab) {
    // The mark holds only while the tab shows the address the response came with: before the new page commits, the tab
    // still shows the one before, and a page shown from the cache without a response keeps the latest one's mark only
    // at that page's own address.
    const response = latest.get(tab.id);
    const whole = response?.challenge && sameDocument(response.url, tab.url) ? WHOLE_PAGE.name : null;
    const { blocked, names } = whole ? { blocked: new Map(), names: [] } : await framesOf(tab);
    const any = Boolean(whole || names.length);
    if (any && !seen.has(tab.id)) seen.set(tab.id, now());
    if (!any) seen.delete(tab.id);
    return { whole, blocked, names, any };
  }

  async function setPill(tab, on) {
    if (on === pills.has(tab.id)) return;
    if (on) pills.add(tab.id);
    else pills.delete(tab.id);
    await content.call(tab.id, 0, "indicator.check", { on }).catch(() => {});
  }

  // Tells the user once a check has stayed a moment: the pill on the page says so, and the window asks for attention
  // once per page load, without coming to the front. A page can imitate a check, so it gets no more than that.
  async function notice(tab, found) {
    if (!found.any) {
      await setPill(tab, false);
      return;
    }
    if (now() - seen.get(tab.id) < HOLD_MS) return;
    await setPill(tab, true);
    if (asked.has(tab.id)) return;
    asked.add(tab.id);
    await api.windows.update(tab.windowId, { drawAttention: true }).catch(() => {});
  }

  return {
    find,
    notice,
    onHeadersReceived,
    onCommitted,
    onSameDocument,
    onRemoved,
    install() {
      api.webRequest.onHeadersReceived.addListener(onHeadersReceived, { urls: ["http://*/*", "https://*/*"], types: ["main_frame"] }, ["responseHeaders"]);
      api.webNavigation.onCommitted.addListener(onCommitted);
      api.webNavigation.onHistoryStateUpdated.addListener(onSameDocument);
      api.webNavigation.onReferenceFragmentUpdated.addListener(onSameDocument);
      api.tabs.onRemoved.addListener(onRemoved);
    },
  };
}
