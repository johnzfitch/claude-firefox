import test from "node:test";
import assert from "node:assert/strict";
import { collectTree, pageTools } from "../../extension/background/tools/page.js";

function fakeContent(frames) {
  const calls = [];
  return {
    calls,
    async call(tabId, frameId, op, args) {
      calls.push({ frameId, op, args });
      const frame = frames[frameId];
      if (frame instanceof Error) throw frame;
      return { nodes: frame, truncated: false, viewport: { width: 800, height: 600 } };
    },
  };
}

test("cross-origin frames are spliced in under their iframe with prefixed refs", async () => {
  const content = fakeContent({
    0: [{ level: 0, role: "main", ref: "ref_1" }, { level: 1, role: "iframe", ref: "ref_2", frame: 7 }, { level: 1, role: "button", name: "After", ref: "ref_3" }],
    7: [{ level: 0, role: "button", name: "Inside", ref: "f7_ref_1" }],
  });
  const { nodes } = await collectTree(content, 1, { filter: "all", depth: 15, refId: null });
  assert.deepEqual(nodes.map((n) => [n.level, n.name ?? n.role]), [[0, "main"], [1, "iframe"], [2, "Inside"], [1, "After"]]);
  assert.deepEqual(content.calls.map((c) => [c.frameId, c.args.framePrefix]), [[0, ""], [7, "f7_"]]);
});

test("frame failures become a note instead of failing the whole read", async () => {
  const content = fakeContent({ 0: [{ level: 0, role: "iframe", ref: "ref_1", frame: 9 }], 9: new Error("Cannot access this page") });
  const text = await pageTools({ content }).read_page.run({ tab: { id: 1 }, args: {} });
  assert.match(text, /^iframe \[ref_1\] \[frame 9\]\n note "frame contents unavailable: Cannot access this page"\n\nViewport: 800x600$/);
});

test("a frame-prefixed ref_id is read from that frame", async () => {
  const content = fakeContent({ 7: [{ level: 0, role: "form", ref: "f7_ref_4" }] });
  await pageTools({ content }).read_page.run({ tab: { id: 1 }, args: { ref_id: "f7_ref_4" } });
  assert.deepEqual(content.calls[0], { frameId: 7, op: "tree.build", args: { filter: "all", depth: 15, refId: "f7_ref_4", framePrefix: "f7_" } });
});

test("a page with no size yet is said to be so, not shown as having nothing on it", async () => {
  const content = { async call() { return { nodes: [], truncated: false, viewport: { width: 0, height: 0 } }; } };
  const text = await pageTools({ content }).read_page.run({ tab: { id: 1 }, args: { filter: "interactive" } });
  assert.match(text, /^\(no elements matched\)\n\nViewport: 0x0\nThe page has no size yet, so nothing is on screen: it may still be opening\. Wait a moment and call again\.$/);
});

test("a cross-origin frame whose frame element is hidden is told so", async () => {
  const content = fakeContent({
    0: [{ level: 0, role: "iframe", ref: "ref_1", frame: 7, hidden: true }, { level: 0, role: "iframe", ref: "ref_2", frame: 8 }],
    7: [],
    8: [],
  });
  await collectTree(content, 1, { filter: "all", depth: 15, refId: null });
  assert.deepEqual(content.calls.slice(1).map((c) => [c.frameId, c.args.hiddenFrame]), [[7, true], [8, false]]);
});

test("page text names what it left out, the frames it didn't read, and what an image-only page holds", async () => {
  const { formatPageText } = await import("../../extension/background/tools/page.js");
  const page = { title: "T", url: "https://x.test/", tag: "body", text: "Some text here", links: 3, images: 0 };
  assert.equal(formatPageText({ ...page, leftOut: [{ kind: "navigation", ref: "ref_1", length: 41 }, { kind: "footer", ref: "ref_9", length: 1 }], frames: 2 }, 50_000),
    "Title: T\nURL: https://x.test/\nSource element: <body>\n---\nSome text here\n\nLeft out, as the page has no main element: navigation ref_1 (41 characters), footer ref_9 (1 character). get_page_text with one of these refs as ref_id reads it.\nThe page has 2 frames, whose text isn't included: read_page lists them, and get_page_text with a frame's ref as ref_id reads one.");
  assert.equal(formatPageText({ ...page, text: "", links: 1, images: 24 }, 50_000),
    "No text content found. The page may consist mostly of images, video or canvas. It has 1 link and 24 images: find or read_page lists them, and a screenshot shows them.");
  assert.equal(formatPageText({ ...page, text: "", links: 0, images: 0 }, 50_000), "No text content found. The page may consist mostly of images, video or canvas.");
});

test("get_page_text reads a ref in the frame it names, and a cross-origin frame element's ref reads that frame", async () => {
  const calls = [];
  const content = { call: async (tabId, frameId, op, args) => {
    calls.push([frameId, op, args]);
    return frameId === 0 && args.refId === "ref_4" ? { frameId: 7 } : { title: "F", url: "https://f.test/", tag: "body", text: "Frame text", leftOut: [], frames: 0 };
  } };
  const tools = pageTools({ api: {}, content });
  await tools.get_page_text.run({ tab: { id: 1 }, args: { ref_id: "ref_4" } });
  assert.deepEqual(calls.map(([frameId, , args]) => [frameId, args.refId ?? null]), [[0, "ref_4"], [7, null]]);
});
