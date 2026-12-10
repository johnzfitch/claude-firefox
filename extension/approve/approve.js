(() => {
  // A page that frames this one could line its own controls up with Allow.
  if (window.top !== window) return;
  // Allow waits until the window has been in front this long, so a keypress or click meant for another window can't land on it.
  const ENABLE_AFTER_MS = 1000;
  const allow = document.getElementById("allow");
  const deny = document.getElementById("deny");
  const status = document.getElementById("status");
  let open = true;
  let timer = null;

  function arm() {
    clearTimeout(timer);
    allow.disabled = true;
    if (open) timer = setTimeout(() => { allow.disabled = !open; }, ENABLE_AFTER_MS);
  }

  function close(message) {
    open = false;
    clearTimeout(timer);
    allow.disabled = deny.disabled = true;
    status.textContent = message;
  }

  // Only the user's own input is trusted; nothing else can press these.
  function answer(allowIt) {
    return (event) => {
      if (!event.isTrusted || !open || (allowIt && allow.disabled)) return;
      close(allowIt ? "Allowed." : "Denied.");
      browser.runtime.sendMessage({ type: "approval.decide", allow: allowIt }).then((taken) => {
        if (!taken) status.textContent = "This request is no longer open.";
      }, () => { status.textContent = "This request is no longer open."; });
    };
  }

  allow.addEventListener("click", answer(true));
  deny.addEventListener("click", answer(false));
  window.addEventListener("focus", arm);
  window.addEventListener("blur", () => { clearTimeout(timer); allow.disabled = true; });
  arm();

  // Show the Stop shortcut as it is now, in case the user changed it in Manage Extension Shortcuts.
  const KEY_NAMES = { Period: ". (Period)", Comma: ", (Comma)", MacCtrl: "Ctrl", Ctrl: navigator.platform.startsWith("Mac") ? "Command" : "Ctrl", Alt: navigator.platform.startsWith("Mac") ? "Option" : "Alt" };
  browser.commands.getAll().then((commands) => {
    const shortcut = commands.find((c) => c.name === "stop-all")?.shortcut;
    document.getElementById("shortcut").textContent = shortcut ? shortcut.split("+").map((key) => KEY_NAMES[key] ?? key).join(" + ") : "(no shortcut is set)";
  }, () => {});

  // A page with no request to show, such as a closed prompt window Firefox reopened, closes its own tab.
  const leave = () => {
    close("This request is no longer open.");
    browser.tabs.getCurrent().then((tab) => tab && browser.tabs.remove(tab.id)).catch(() => {});
  };
  browser.runtime.sendMessage({ type: "approval.query" }).then((request) => {
    if (request) document.getElementById("tag").textContent = request.tag;
    else leave();
  }, leave);
})();
