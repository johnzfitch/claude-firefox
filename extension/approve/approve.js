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

  browser.runtime.sendMessage({ type: "approval.query" }).then((request) => {
    if (request) document.getElementById("tag").textContent = request.tag;
    else close("This request is no longer open.");
  }, () => close("This request is no longer open."));
})();
