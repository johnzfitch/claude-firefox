(() => {
  if (globalThis.__cf?.text) return;
  const cf = (globalThis.__cf ??= {});
  const CONTENT = "main, [role=main], article";
  // Read whole with innerText: their text is laid out by rules the walk doesn't repeat (tables, form controls, <pre>),
  // or isn't in their light DOM (shadow hosts).
  const WHOLE_TAGS = new Set(["TABLE", "SELECT", "TEXTAREA", "PRE", "BUTTON", "SVG", "MATH", "IFRAME", "FRAME", "OBJECT", "EMBED", "VIDEO", "AUDIO", "CANVAS", "IMG", "INPUT"]);
  // Left out of a page with no main element (item 5): navigation, sidebars and footers, by tag or ARIA role.
  const AROUND_TAGS = { NAV: "navigation", ASIDE: "sidebar", FOOTER: "footer" };
  const AROUND_ROLES = { navigation: "navigation", complementary: "sidebar", contentinfo: "footer" };
  const MAX_LEVEL = 8;
  // A row of links is folded when it has at least this many, each this short, and no text between them (item 2).
  const ROW_LINKS = 3;
  const SHORT_LINK = 30;
  // Marks the start of an indented line until the text is normalized; never in page text.
  const INDENT = "\u0001";

  // Turns the walk's items into text as innerText does. A number is a required line break count; runs of them become
  // the largest count, and those at the start or end are dropped. A string is text, and whitespace counts as one space,
  // only between two pieces of text on the same line, as innerText drops it at the edges of blocks. An item
  // { text, level } is text whose lines are indented by level.
  function assemble(items) {
    let out = "";
    let pending = 0;
    let space = false;
    let started = false;
    for (const raw of items) {
      if (typeof raw === "number") {
        pending = Math.max(pending, raw);
        space = false;
        continue;
      }
      const item = typeof raw === "string" ? raw : raw?.text;
      const level = typeof raw === "object" && raw ? raw.level ?? 0 : 0;
      if (!item) continue;
      if (!/\S/.test(item)) {
        if (started && !pending && !item.includes("\n")) space = true;
        else if (item.includes("\n") && started) out += item;
        continue;
      }
      const indent = INDENT.repeat(level);
      if (started && pending) out += "\n".repeat(pending);
      else if (space) out += " ";
      const lineStart = !started || pending > 0 || out.endsWith("\n");
      pending = 0;
      space = false;
      started = true;
      // Only lines with text are indented, so that blank lines stay blank and still collapse.
      out += (lineStart ? indent : "") + (level ? item.replace(/\n(?=[^\n]*\S)/g, `\n${indent}`) : item);
    }
    return out;
  }

  // Spaces collapsed, at most one blank line; the indent marks become two spaces each.
  const normalize = (text) => text
    .replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim()
    .replace(new RegExp(`^(${INDENT}+) ?`, "gm"), "$1").replace(new RegExp(INDENT, "g"), "  ");

  const styleOf = (el) => el.ownerDocument.defaultView.getComputedStyle(el);
  const displayOf = (el) => styleOf(el).display;
  // Outer display: inline-level boxes add no line breaks.
  const isInlineLevel = (display) => display.startsWith("inline") || display === "ruby" || display === "contents";
  const isTablePart = (display) => display.startsWith("table-");
  const squeeze = (text) => String(text ?? "").replace(/\s+/g, "");
  const tagOf = (el) => el.tagName.toUpperCase();
  const classesOf = (el) => (typeof el.className === "string" ? el.className.split(/\s+/).filter(Boolean) : []);

  // The children that lay out as this element's children: those of a display: contents child count as its own.
  function* layoutChildren(el) {
    for (const child of el.children) {
      const display = displayOf(child);
      if (display === "contents") yield* layoutChildren(child);
      else yield [child, display];
    }
  }

  // aria-hidden text that the walk leaves out (item 4): a copy of a sibling's text, as a price written once for screen
  // readers and again in visible pieces; or a box entirely off the page, as test probes some sites leave in.
  function hiddenCopy(el) {
    if (el.getAttribute("aria-hidden") !== "true") return false;
    const text = squeeze(el.textContent);
    if (!text) return false;
    // The sibling has to be drawn (an off-screen box counts), or both copies would be lost.
    for (const sibling of el.parentElement?.children ?? []) {
      if (sibling !== el && sibling.getAttribute("aria-hidden") !== "true" && squeeze(sibling.textContent) === text && sibling.checkVisibility({ checkVisibilityCSS: true })) return true;
    }
    // An element with no box (display: contents) has an empty rect at 0,0, which is not off the page.
    if (!el.getClientRects().length) return false;
    const rect = el.getBoundingClientRect();
    const win = el.ownerDocument.defaultView;
    return rect.right + win.scrollX < 0 || rect.bottom + win.scrollY < 0;
  }

  // Found once per read: the aria-hidden copies under the source, and the elements that hold one.
  function findCopies(source) {
    const copies = new Set([...source.querySelectorAll('[aria-hidden="true"]')].filter(hiddenCopy));
    const holders = new Set();
    for (const copy of copies) {
      for (let el = copy.parentElement; el && !holders.has(el); el = el === source ? null : el.parentElement) holders.add(el);
    }
    return { copies, holders };
  }

  // The kinds of child an element has, each as its tag and first class; elements built from the same template have the
  // same kinds. Kept once per element for the read.
  function shapeOf(el, cache) {
    let shape = cache.get(el);
    if (shape == null) {
      shape = [...new Set([...el.children].map((child) => `${tagOf(child)}.${classesOf(child)[0] ?? ""}`))].sort().join(" ");
      cache.set(el, shape);
    }
    return shape;
  }
  // At least this many kinds of child, so that two rows of utility classes with a span or two don't count.
  const SHAPE_KINDS = 3;

  // Whether the element is read part by part. It is when it holds blocks and nothing that innerText would treat
  // differently from the walk: no text of its own, no table parts, no shadow root. One that holds aria-hidden copies
  // is read part by part too, so that they can be left out.
  function walksInto(el, ctx) {
    if (WHOLE_TAGS.has(tagOf(el)) || el.openOrClosedShadowRoot || el.shadowRoot) return false;
    const copies = ctx.found.holders.has(el);
    if (!copies) for (const node of el.childNodes) if (node.nodeType === 3 && /\S/.test(node.textContent)) return false;
    let blocks = false;
    for (const [child, display] of layoutChildren(el)) {
      if (!display || isTablePart(display)) return false;
      if (display !== "none" && (!isInlineLevel(display) || wrapsBlocks(child))) blocks = true;
    }
    return blocks || copies;
  }

  // An inline element that only wraps blocks, with no text of its own, such as a custom element left at its default
  // display around a comment: its blocks break lines as if it weren't there.
  function wrapsBlocks(el) {
    for (const node of el.childNodes) if (node.nodeType === 3 && /\S/.test(node.textContent)) return false;
    for (const [child, display] of layoutChildren(el)) {
      if (display !== "none" && (!isInlineLevel(display) || wrapsBlocks(child))) return true;
    }
    return false;
  }

  // A row of short links with no text between them, such as "permalink embed save report reply" (item 2).
  function linkRow(el) {
    const links = [...el.querySelectorAll("a[href], [role=link]")].filter((a) => squeeze(a.innerText));
    if (links.length < ROW_LINKS || links.some((a) => a.innerText.trim().length > SHORT_LINK)) return 0;
    return links.map((a) => squeeze(a.innerText)).join("") === squeeze(el.innerText) ? links.length : 0;
  }

  // The nesting level for an element's text (item 1): nested list items, blockquotes, articles and comments, and
  // containers repeated inside each other, such as old Reddit's comments: plain divs that share at least two classes
  // and the same kinds of child with one that contains them. Sharing classes alone isn't enough, as on Amazon, where
  // rows with the same utility classes sit inside each other.
  function enter(el, ctx) {
    const tag = tagOf(el);
    const role = el.getAttribute("role");
    const next = { ...ctx, path: [...ctx.path, el] };
    if (tag === "LI") next.li = ctx.li + 1;
    if (tag === "BLOCKQUOTE") next.quotes = ctx.quotes + 1;
    if (tag === "ARTICLE" || role === "article" || role === "comment") next.articles = ctx.articles + 1;
    const classes = classesOf(el);
    if (classes.length >= 2) {
      const shared = (other) => classesOf(other).filter((c) => classes.includes(c)).length >= 2;
      const shape = shapeOf(el, ctx.shapes);
      const repeats = shape.split(" ").length < SHAPE_KINDS ? 0 : ctx.path.filter((a) => tagOf(a) === tag && shared(a) && shapeOf(a, ctx.shapes) === shape).length;
      next.repeats = Math.max(ctx.repeats, repeats);
    }
    const nesting = Math.max(next.li - 1, next.articles - 1, next.repeats, 0) + next.quotes;
    next.level = Math.min(MAX_LEVEL, nesting);
    return next;
  }

  // The part of the page around the content, left out when the page has no main element (item 5).
  function around(el, ctx) {
    if (!ctx.skipAround) return null;
    return AROUND_TAGS[tagOf(el)] ?? AROUND_ROLES[el.getAttribute("role")] ?? null;
  }

  // The items for one element, in innerText's terms.
  function itemsOf(el, items, ctx, display = displayOf(el)) {
    if (!display || display === "none") return;
    if (ctx.found.copies.has(el)) return;
    const kind = around(el, ctx);
    if (kind) {
      const length = squeeze(el.innerText).length;
      if (length) ctx.leftOut.push({ kind, ref: cf.tree.refFor(el, ctx.framePrefix), length });
      return;
    }
    const inner = enter(el, ctx);
    const breaks = tagOf(el) === "P" ? 2 : isInlineLevel(display) ? 0 : 1;
    if (breaks) items.push(breaks);
    if (walksInto(el, inner)) {
      const visible = styleOf(el).visibility === "visible";
      for (const node of el.childNodes) {
        if (node.nodeType === 3) {
          // Only an element holding aria-hidden copies is walked into with text of its own.
          if (/\S/.test(node.textContent)) {
            if (visible) items.push({ text: node.textContent.replace(/\s+/g, " "), level: inner.level });
          } else if (node.textContent) items.push(" ");
        } else if (node.nodeType === 1) {
          if (tagOf(node) === "BR") items.push("\n");
          else itemsOf(node, items, inner);
        }
      }
    } else {
      // The element being read is never folded itself: asking for a row of links shows the links.
      const row = inner.path.length === 1 ? 0 : linkRow(el);
      items.push({ text: row ? `[${row} links]` : el.innerText, level: inner.level });
    }
    if (breaks) items.push(breaks);
  }

  function readText(source, ctx) {
    const items = [];
    const found = findCopies(source);
    itemsOf(source, items, { path: [], li: 0, quotes: 0, articles: 0, repeats: 0, level: 0, leftOut: [], found, shapes: new Map(), ...ctx });
    return normalize(assemble(items));
  }

  // Frames with web addresses, which get_page_text doesn't read into.
  function webFrames(doc) {
    return [...doc.querySelectorAll("iframe, frame")].filter((frame) => {
      if (displayOf(frame) === "none") return false;
      try {
        return /^https?:$/.test(new URL(frame.src, doc.baseURI).protocol) && frame.getAttribute("src");
      } catch {
        return false;
      }
    }).length;
  }

  function counts(root) {
    return { links: root.querySelectorAll("a[href]").length, images: root.querySelectorAll("img, svg, picture, [role=img]").length };
  }

  // refId reads that element; a frame element's ref reads the frame, or names the frame to read when it is cross-origin.
  // A JSON document is read by content/json.js: jsonPaths selects parts of it, and raw asks for its text as it is.
  function pageText({ refId = null, framePrefix = "", jsonPaths = null, raw = false, maxChars } = {}) {
    if (!refId) {
      const json = cf.json.read({ paths: jsonPaths, raw, maxChars });
      if (json) return { title: document.title, url: document.location.href, tag: "body", text: json.text, json: { mode: json.mode, size: json.size, limit: json.limit, unmatched: json.unmatched ?? [], rounded: Boolean(json.rounded) } };
    }
    if (jsonPaths) throw new Error("json_paths reads parts of a JSON document, and this page is not one. Leave json_paths out to read its text.");
    let source;
    let picked = false;
    if (refId) {
      source = cf.tree.resolve(refId);
      const tag = tagOf(source);
      if (tag === "IFRAME" || tag === "FRAME") {
        let doc = null;
        try {
          doc = source.contentDocument;
        } catch {
          doc = null;
        }
        if (!doc?.body) return { frameId: browser.runtime.getFrameId(source) };
        source = doc.body;
      }
    } else {
      const longest = [...document.querySelectorAll(CONTENT)].reduce((best, el) => (!best || el.innerText.length > best.innerText.length ? el : best), null);
      source = longest ?? document.body;
      picked = !longest;
    }
    const leftOut = [];
    const text = readText(source, { framePrefix, leftOut, skipAround: picked });
    const doc = source.ownerDocument;
    return {
      title: doc.title,
      url: doc.location.href,
      tag: tagOf(source).toLowerCase(),
      text,
      leftOut,
      frames: refId ? 0 : webFrames(doc),
      // A page read whole counts its links and images everywhere, not only in its main element.
      ...counts(refId ? source : doc),
    };
  }

  cf.text = { pageText, assemble, normalize };
})();
