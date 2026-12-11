(() => {
  if (globalThis.__cf?.checks) return;
  const cf = (globalThis.__cf ??= {});
  // A frame smaller than this, as a provider's 1x1 helper frames are, has nothing to press.
  const MIN_SIDE = 30;

  // Every frame element in the document, including those in shadow roots, closed ones too: Turnstile puts its frame in
  // a closed one.
  function frameElements(root, out = []) {
    for (const el of root.querySelectorAll("*")) {
      const tag = el.tagName.toUpperCase();
      if (tag === "IFRAME" || tag === "FRAME") out.push(el);
      const shadow = el.openOrClosedShadowRoot ?? el.shadowRoot;
      if (shadow) frameElements(shadow, out);
    }
    return out;
  }

  // Shown means drawn (not display: none, transparent or visibility: hidden, which is how providers keep their challenge
  // frames until needed), at least 30 pixels a side, and not placed off the page.
  function isShown(el) {
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const rect = el.getBoundingClientRect();
    const win = el.ownerDocument.defaultView;
    return rect.width >= MIN_SIDE && rect.height >= MIN_SIDE && rect.right + win.scrollX > 0 && rect.bottom + win.scrollY > 0;
  }

  // Which of these frames this document shows, and which of these answer fields all hold an answer. A provider writes
  // its token into its field when the check is passed, while its frame stays on the page.
  function inspect({ frameIds = [], fields = [] } = {}) {
    const wanted = new Set(frameIds);
    const shown = [];
    for (const el of frameElements(document)) {
      const id = browser.runtime.getFrameId(el);
      if (wanted.has(id) && isShown(el)) shown.push(id);
    }
    const answered = fields.filter((name) => {
      const inputs = [...document.getElementsByName(name)];
      return inputs.length > 0 && inputs.every((input) => String(input.value ?? "").length > 0);
    });
    return { shown, answered };
  }

  cf.checks = { inspect };
})();
