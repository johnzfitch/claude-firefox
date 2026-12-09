(() => {
  if (window.top !== window) return;
  const list = document.getElementById("sessions");
  const empty = document.getElementById("empty");
  const STATES = { waiting: "waiting for you to allow it", allowed: "running", denied: "denied" };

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
      if (s.decision !== "denied") {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = s.stopped ? "Resume" : "Stop";
        button.addEventListener("click", only((event) => send({ type: s.stopped ? "panel.resume" : "panel.stop", sessionId: s.sessionId })));
        item.append(button);
      }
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
  send({ type: "panel.state" });
  setInterval(() => send({ type: "panel.state" }), 1000);
})();
