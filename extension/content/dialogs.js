(() => {
  if (globalThis.__cf?.dialogs) return;
  const cf = (globalThis.__cf ??= {});
  const MAX_MESSAGE = 500;
  let enabled = false;
  // confirm() answers OK only while an action Claude marked accept_confirm runs; otherwise Cancel.
  let confirmOk = false;
  // Whether the page set up a "Leave page?" check, which Claude's tabs skip.
  let leaveCheck = false;

  const text = (value) => {
    try {
      return String(value ?? "").slice(0, MAX_MESSAGE);
    } catch {
      return "";
    }
  };
  const report = (kind, message, answer) => {
    browser.runtime.sendMessage({ type: "dialog", kind, message: text(message), answer }).catch(() => {});
  };

  cf.dialogs = {
    enable({ on, confirm }) {
      enabled = on === true;
      confirmOk = enabled && confirm === true;
      return {};
    },
  };

  const page = window.wrappedJSObject;

  // At document_start this runs before page scripts, so stopping propagation keeps their handlers from asking "Leave page?".
  window.addEventListener("beforeunload", (event) => {
    if (!enabled) return;
    event.stopImmediatePropagation();
    let handler = null;
    try {
      handler = page?.onbeforeunload;
    } catch {
      // A page can make the property throw.
    }
    // A page can fire the event itself, which leaves nothing.
    if (event.isTrusted && (leaveCheck || handler != null)) report("leave", "", null);
  }, true);

  browser.runtime.sendMessage({ type: "dialogs.query" }).then((reply) => {
    if (typeof reply?.on === "boolean") enabled = reply.on;
    confirmOk = enabled && reply?.confirm === true;
  }, () => {});

  if (!page) return;
  // As in console-hook.js, the page's functions are kept on the window for later injections to find.
  if (!page.__claudeFirefoxDialogOriginals) {
    const kept = new page.Object();
    for (const name of ["alert", "confirm", "prompt", "addEventListener"]) kept[name] = page[name];
    const descriptor = new page.Object();
    descriptor.value = kept;
    descriptor.configurable = true;
    page.Object.defineProperty(page, "__claudeFirefoxDialogOriginals", descriptor);
  }
  const originals = page.__claudeFirefoxDialogOriginals;
  // A page that an older version of this script already ran in kept fewer of its functions.
  if (!originals.addEventListener) originals.addEventListener = page.addEventListener;

  exportFunction(function alert(...args) {
    if (!enabled) return originals.alert.call(this, ...args);
    report("alert", args[0], null);
    return undefined;
  }, page, { defineAs: "alert" });
  exportFunction(function confirm(...args) {
    if (!enabled) return originals.confirm.call(this, ...args);
    const answer = confirmOk;
    report("confirm", args[0], answer);
    return answer;
  }, page, { defineAs: "confirm" });
  // Only notes that the page listens for beforeunload, so a skipped "Leave page?" check can be reported.
  exportFunction(function addEventListener(...args) {
    try {
      if (String(args[0]).toLowerCase() === "beforeunload") leaveCheck = true;
    } catch {
      // A type that can't become a string is the page's own error to get.
    }
    return originals.addEventListener.call(this, ...args);
  }, page, { defineAs: "addEventListener" });
  exportFunction(function prompt(...args) {
    if (!enabled) return originals.prompt.call(this, ...args);
    const answer = args[1] === undefined ? "" : String(args[1]);
    report("prompt", args[0], text(answer));
    return answer;
  }, page, { defineAs: "prompt" });
})();
