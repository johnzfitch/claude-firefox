(() => {
  if (globalThis.__cf?.text) return;
  const cf = (globalThis.__cf ??= {});
  const CONTENT = "main, [role=main], article";
  // Read whole with innerText: their text is laid out by rules the walk doesn't repeat (tables, form controls, <pre>),
  // or isn't in their light DOM (shadow hosts).
  const WHOLE_TAGS = new Set(["TABLE", "SELECT", "TEXTAREA", "PRE", "BUTTON", "SVG", "MATH", "IFRAME", "FRAME", "OBJECT", "EMBED", "VIDEO", "AUDIO", "CANVAS", "IMG", "INPUT"]);

  // Turns the walk's items into text as innerText does: a number is a required line break count, a string is text.
  // Runs of breaks become the largest count in the run, and breaks at the start or end are dropped. Whitespace counts
  // as one space, and only between two pieces of text on the same line, as innerText drops it at the edges of blocks.
  function assemble(items) {
    let out = "";
    let pending = 0;
    let space = false;
    let started = false;
    for (const item of items) {
      if (typeof item === "number") {
        pending = Math.max(pending, item);
        space = false;
        continue;
      }
      if (!item) continue;
      if (!/\S/.test(item)) {
        if (started && !pending && !item.includes("\n")) space = true;
        else if (item.includes("\n") && started) out += item;
        continue;
      }
      if (started && pending) out += "\n".repeat(pending);
      else if (space) out += " ";
      pending = 0;
      space = false;
      started = true;
      out += item;
    }
    return out;
  }

  const normalize = (text) => text.replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

  const displayOf = (el) => el.ownerDocument.defaultView.getComputedStyle(el).display;
  // Outer display: inline-level boxes add no line breaks.
  const isInlineLevel = (display) => display.startsWith("inline") || display === "ruby" || display === "contents";
  const isTablePart = (display) => display.startsWith("table-");

  // The children that lay out as this element's children: those of a display: contents child count as its own.
  function* layoutChildren(el) {
    for (const child of el.children) {
      const display = displayOf(child);
      if (display === "contents") yield* layoutChildren(child);
      else yield [child, display];
    }
  }

  // Whether the element is read part by part. It is when it holds blocks and nothing that innerText would treat
  // differently from the walk: no text of its own, no table parts, no shadow root.
  function walksInto(el) {
    if (WHOLE_TAGS.has(el.tagName.toUpperCase()) || el.openOrClosedShadowRoot || el.shadowRoot) return false;
    for (const node of el.childNodes) if (node.nodeType === 3 && /\S/.test(node.textContent)) return false;
    let blocks = false;
    for (const [, display] of layoutChildren(el)) {
      if (!display || isTablePart(display)) return false;
      if (display !== "none" && !isInlineLevel(display)) blocks = true;
    }
    return blocks;
  }

  // The items for one element, in innerText's terms. visit is called for each element read whole or walked into.
  function itemsOf(el, items, display = displayOf(el)) {
    if (!display || display === "none") return;
    const breaks = el.tagName.toUpperCase() === "P" ? 2 : isInlineLevel(display) ? 0 : 1;
    if (breaks) items.push(breaks);
    if (walksInto(el)) {
      for (const node of el.childNodes) {
        if (node.nodeType === 3) {
          if (node.textContent) items.push(" ");
        } else if (node.nodeType === 1) {
          if (node.tagName.toUpperCase() === "BR") items.push("\n");
          else itemsOf(node, items);
        }
      }
    } else {
      items.push(el.innerText);
    }
    if (breaks) items.push(breaks);
  }

  function readText(source) {
    const items = [];
    itemsOf(source, items);
    return normalize(assemble(items));
  }

  function pageText() {
    const longest = [...document.querySelectorAll(CONTENT)].reduce((best, el) => (!best || el.innerText.length > best.innerText.length ? el : best), null);
    const source = longest ?? document.body;
    return { title: document.title, url: location.href, tag: source.tagName.toLowerCase(), text: readText(source) };
  }

  cf.text = { pageText, assemble, normalize };
})();
