(() => {
  if (window.top !== window) return;
  const list = document.getElementById("sites");
  const empty = document.getElementById("empty");
  const warning = document.getElementById("warning");
  const error = document.getElementById("error");
  const input = document.getElementById("site");

  function render(reply) {
    if (!reply) return;
    error.textContent = reply.error ?? "";
    const policy = reply.policy;
    if (!policy) return;
    for (const radio of document.querySelectorAll('input[name="mode"]')) radio.checked = radio.value === policy.mode;
    list.replaceChildren(...policy.sites.map((site) => {
      const item = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = site;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", `Remove ${site}`);
      remove.addEventListener("click", only(() => send({ type: "sites.remove", site })));
      item.append(name, remove);
      return item;
    }));
    empty.hidden = policy.sites.length > 0;
    warning.hidden = !(policy.mode === "allow" && policy.sites.length === 0);
    if (reply.added) input.value = "";
  }

  // Only the user's own clicks and key presses count.
  function only(fn) {
    return (event) => {
      if (!event.isTrusted) {
        event.preventDefault();
        return;
      }
      fn(event);
    };
  }

  const send = (msg) => browser.runtime.sendMessage(msg).then(render, () => {});

  // Firefox fires submit and change itself even when a script started them, so those events say nothing about who acted:
  // the click or key press behind them is what gets checked.
  const add = () => send({ type: "sites.add", site: input.value });
  document.getElementById("add").addEventListener("submit", (event) => event.preventDefault());
  document.getElementById("add-button").addEventListener("click", only(add));
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") only(add)(event);
  });
  for (const radio of document.querySelectorAll('input[name="mode"]')) {
    // A scripted click still flips the radio, so the page is redrawn from the stored list.
    radio.addEventListener("click", (event) => send(event.isTrusted ? { type: "sites.mode", mode: radio.value } : { type: "sites.get" }));
  }
  send({ type: "sites.get" });
})();
