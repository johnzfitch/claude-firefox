(() => {
  if (globalThis.__cf?.dialogs) return;
  const cf = (globalThis.__cf ??= {});
  const MAX_MESSAGE = 500;
  let enabled = false;
  // confirm() answers OK only while an action Claude marked accept_confirm runs; otherwise Cancel.
  let confirmOk = false;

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
    enable({ on, confirm, session }) {
      enabled = on === true;
      confirmOk = enabled && confirm === true;
      if (typeof session === "boolean") cf.consoleHook?.session(session);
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
    // A page can fire the event itself, which leaves nothing. Only a check set through onbeforeunload is seen: one added
    // with addEventListener would need window.addEventListener replaced, which any page could notice.
    if (event.isTrusted && handler != null) report("leave", "", null);
  }, true);

  browser.runtime.sendMessage({ type: "dialogs.query" }).then((reply) => {
    if (typeof reply?.on === "boolean") enabled = reply.on;
    confirmOk = enabled && reply?.confirm === true;
    cf.consoleHook?.session(reply?.session === true);
  }, () => cf.consoleHook?.session(false));

  if (!page) return;
  // An earlier build kept the page's functions on the window and replaced window.addEventListener. Once that build is
  // gone its replacement belongs to a dead sandbox and throws, so tabs left open across an update get the original back.
  try {
    const old = page.__claudeFirefoxDialogOriginals;
    if (old) {
      if (Object.prototype.hasOwnProperty.call(window.wrappedJSObject, "addEventListener")) {
        delete page.addEventListener;
        if (Object.prototype.hasOwnProperty.call(page, "addEventListener")) page.addEventListener = old.addEventListener;
      }
      delete page.__claudeFirefoxDialogOriginals;
    }
  } catch {
    // A page can lock its window down; nothing more can be done for it.
  }
  // As in console-hook.js, Firefox's view of the page gives the browser's own functions, so nothing is kept on the page.
  const originals = {};
  for (const name of ["alert", "confirm", "prompt"]) {
    const native = window[name];
    originals[name] = native?.wrappedJSObject ?? native;
  }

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
  exportFunction(function prompt(...args) {
    if (!enabled) return originals.prompt.call(this, ...args);
    const answer = args[1] === undefined ? "" : String(args[1]);
    report("prompt", args[0], text(answer));
    return answer;
  }, page, { defineAs: "prompt" });
})();
