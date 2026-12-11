import { guardFor } from "../guard.js";
import { formatFind, parseRef, renderTree, scoreNodes, truncateAtLine } from "../tree.js";

const prefixFor = (frameId) => (frameId ? `f${frameId}_` : "");

export async function collectTree(content, tabId, { filter, depth, refId }) {
  const target = refId ? parseRef(refId) : { frameId: 0, ref: null };
  const root = await content.call(tabId, target.frameId, "tree.build", { filter, depth, refId: target.ref, framePrefix: prefixFor(target.frameId) });
  const nodes = await expandFrames(content, tabId, root.nodes, { filter, depth });
  return { nodes, truncated: root.truncated, viewport: root.viewport };
}

async function expandFrames(content, tabId, nodes, options) {
  const out = [];
  for (const node of nodes) {
    out.push(node);
    if (!node.frame) continue;
    let sub;
    try {
      // A frame that isn't shown can't tell so from inside when it is cross-origin, so it is told.
      sub = await content.call(tabId, node.frame, "tree.build", { ...options, refId: null, framePrefix: prefixFor(node.frame), hiddenFrame: Boolean(node.hidden) });
    } catch (err) {
      out.push({ level: node.level + 1, role: "note", name: `frame contents unavailable: ${err.message}` });
      continue;
    }
    for (const child of await expandFrames(content, tabId, sub.nodes, options)) out.push({ ...child, level: child.level + node.level + 1 });
  }
  return out;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// Every part of the page the text leaves out is named, with a way to read it (Phase 5b rule).
export function formatPageText(page, maxChars) {
  const notes = [];
  if (page.leftOut?.length) {
    const parts = page.leftOut.map(({ kind, ref, length }) => `${kind} ${ref} (${plural(length, "character")})`).join(", ");
    notes.push(`Left out, as the page has no main element: ${parts}. get_page_text with one of these refs as ref_id reads it.`);
  }
  if (page.frames) notes.push(`The page has ${plural(page.frames, "frame")}, whose text isn't included: read_page lists them, and get_page_text with a frame's ref as ref_id reads one.`);
  const tail = notes.length ? `\n\n${notes.join("\n")}` : "";
  if (page.text.length < 10) {
    const has = page.links || page.images ? ` It has ${plural(page.links ?? 0, "link")} and ${plural(page.images ?? 0, "image")}: find or read_page lists them, and a screenshot shows them.` : "";
    return `No text content found. The page may consist mostly of images, video or canvas.${has}${tail}`;
  }
  const text = truncateAtLine(page.text, maxChars, "Pass a larger max_chars, or use get_page_text with a ref_id to read a smaller part.");
  return `Title: ${page.title}\nURL: ${page.url}\nSource element: <${page.tag}>\n---\n${text}${tail}`;
}

export function pageTools({ api, content }) {
  return {
    read_page: {
      tabScoped: true,
      async run({ tab, args }) {
        const filter = args.filter === "interactive" ? "interactive" : "all";
        const { nodes, truncated, viewport } = await collectTree(content, tab.id, { filter, depth: args.depth ?? 15, refId: args.ref_id ?? null });
        // Links are shortened unless the call focuses on an element, which is how a whole link is read.
        const text = renderTree(nodes, { maxChars: args.max_chars ?? 50_000, truncatedNodes: truncated, focused: !!args.ref_id, fullLinks: !!args.ref_id });
        // A page that hasn't been laid out yet, as just after a window opens, has nothing on screen.
        const unsized = viewport.width === 0 || viewport.height === 0 ? "\nThe page has no size yet, so nothing is on screen: it may still be opening. Wait a moment and call again." : "";
        return `${text}\n\nViewport: ${viewport.width}x${viewport.height}${unsized}`;
      },
    },
    find: {
      tabScoped: true,
      async run({ tab, args }) {
        const query = String(args.query ?? "").trim();
        if (!query) throw new Error("find: query is required");
        const { nodes } = await collectTree(content, tab.id, { filter: "all", depth: 100, refId: null });
        return formatFind(scoreNodes(nodes, query), query);
      },
    },
    get_page_text: {
      tabScoped: true,
      async run({ tab, args }) {
        const target = args.ref_id ? parseRef(args.ref_id) : { frameId: 0, ref: null };
        let page = await content.call(tab.id, target.frameId, "text.pageText", { refId: target.ref, framePrefix: prefixFor(target.frameId) });
        // The ref of a cross-origin frame's element reads that frame.
        if (page.frameId != null) page = await content.call(tab.id, page.frameId, "text.pageText", { framePrefix: prefixFor(page.frameId) });
        return formatPageText(page, args.max_chars ?? 50_000);
      },
    },
    form_input: {
      tabScoped: true,
      async run({ tab, args }) {
        const { frameId, ref } = parseRef(args.ref);
        const guard = await guardFor(api, tab, frameId, "form_input");
        return content.call(tab.id, frameId, "form.setValue", { ref, value: args.value, guard });
      },
    },
    file_upload: {
      tabScoped: true,
      async run({ tab, args }) {
        if (!Array.isArray(args.files) || args.files.length === 0) throw new Error("file_upload: no files were provided");
        const { frameId, ref } = parseRef(args.ref);
        const guard = await guardFor(api, tab, frameId, "file_upload");
        return content.call(tab.id, frameId, "form.setFiles", { ref, files: args.files, guard });
      },
    },
  };
}
