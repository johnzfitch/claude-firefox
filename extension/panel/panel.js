(() => {
  if (window.top !== window) return;
  const list = document.getElementById("sessions");
  const empty = document.getElementById("empty");
  const STATES = { waiting: "waiting for you to allow it", allowed: "running", denied: "denied" };
  // As in the approval window, Allow waits until the panel has been in front this long, so a click or key press meant for
  // something else can't land on it.
  const ENABLE_AFTER_MS = 1000;
  let armed = false;
  let timer = null;

  function arm() {
    clearTimeout(timer);
    setArmed(false);
    timer = setTimeout(() => setArmed(true), ENABLE_AFTER_MS);
  }
  function setArmed(value) {
    armed = value;
    for (const button of document.querySelectorAll("button.allow")) button.disabled = !armed;
  }

  const button = (text, className, msg) => {
    const el = document.createElement("button");
    el.type = "button";
    el.textContent = text;
    if (className) el.className = className;
    el.addEventListener("click", only(() => {
      if (el.disabled) return;
      send(msg);
    }));
    return el;
  };

  function render(state) {
    if (!state) return;
    list.replaceChildren(...state.sessions.map((s) => {
      const item = document.createElement("li");
      const tag = document.createElement("span");
      tag.className = "tag";
      tag.textContent = s.tag;
      const label = document.createElement("span");
      label.className = "state";
      label.textContent = s.decision === "denied" ? STATES.denied : s.stopped ? "stopped" : STATES[s.decision];
      item.append(tag, label);
      if (s.decision === "waiting") {
        // For when the approval window is hidden behind others or was never seen.
        const allow = button("Allow", "allow", { type: "panel.allow", sessionId: s.sessionId });
        allow.disabled = !armed;
        item.append(allow, button("Deny", "", { type: "panel.deny", sessionId: s.sessionId }));
      }
      if (s.decision !== "denied") item.append(button(s.stopped ? "Resume" : "Stop", "", { type: s.stopped ? "panel.resume" : "panel.stop", sessionId: s.sessionId }));
      return item;
    }));
    empty.hidden = state.sessions.length > 0;
  }

  // Only the user's own clicks count.
  function only(fn) {
    return (event) => { if (event.isTrusted) fn(event); };
  }

  const send = (msg) => browser.runtime.sendMessage(msg).then(render, () => {});

  document.getElementById("stop-all").addEventListener("click", only(() => send({ type: "panel.stopAll" })));
  document.getElementById("settings").addEventListener("click", (event) => {
    event.preventDefault();
    browser.runtime.openOptionsPage().then(() => window.close(), () => {});
  });
  window.addEventListener("focus", arm);
  window.addEventListener("blur", () => { clearTimeout(timer); setArmed(false); });
  arm();
  send({ type: "panel.state" });
  setInterval(() => send({ type: "panel.state" }), 1000);
})();
