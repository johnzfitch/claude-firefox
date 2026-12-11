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

test("a JSON document's result says what it is: whole, outlined, or the parts chosen, with what didn't match after any cut", async () => {
  const { formatPageText } = await import("../../extension/background/tools/page.js");
  const page = { title: "", url: "https://x.test/feed.json", tag: "body" };
  const head = "Title: \nURL: https://x.test/feed.json\nSource: JSON document, ";
  assert.equal(formatPageText({ ...page, text: '{"a":1}', json: { mode: "whole", size: 7, unmatched: [] } }, 50_000), `${head}7 characters\n---\n{"a":1}`);
  assert.equal(formatPageText({ ...page, text: "1", json: { mode: "whole", size: 1, unmatched: [] } }, 50_000), `${head}1 character\n---\n1`);
  assert.equal(formatPageText({ ...page, text: "the outline", json: { mode: "outline", size: 66_255, unmatched: [] } }, 50_000), `${head}66,255 characters, outlined\n---\nthe outline`);
  const lines = `[\n${Array.from({ length: 30 }, (unused, i) => `{"n":${i}}`).join(",\n")}\n]`;
  const cut = formatPageText({ ...page, text: lines, json: { mode: "selection", size: 900, unmatched: ["a.b", "c[]"] } }, 100);
  assert.match(cut, /^Title: \nURL: [^\n]+\nSource: JSON document, 900 characters, the parts chosen by json_paths\n---\n\[\n\{"n":0\},/);
  assert.match(cut, /\n\[output truncated at \d+ of \d+ characters\. Pass a larger max_chars, or fewer or narrower json_paths\.\]\n\nNothing matched "a\.b", "c\[\]"\. An array needs \[\] or \[3\] after its key; get_page_text without json_paths outlines the keys\.$/);
  assert.match(formatPageText({ ...page, text: "", json: { mode: "selection", size: 900, unmatched: ["zzz"] } }, 50_000), /---\n\(nothing selected\)\n\nNothing matched "zzz"\./);
  assert.match(formatPageText({ ...page, text: '{"id":1}', json: { mode: "selection", size: 900, unmatched: ["zzz"], rounded: true } }, 50_000),
    /---\n\{"id":1\}\n\nNothing matched "zzz"\.[^\n]*\n\nThis Firefox rounds numbers of more than 15 digits when it reads JSON, so a long id here may be wrong in its last digits\. max_chars returns the raw text, where they are exact\.$/);
  assert.match(formatPageText({ ...page, text: "[1,2", json: { mode: "large", size: 6_000_000, limit: 5_000_000, unmatched: [] } }, 50_000),
    /---\n\[1,2\n\[The document is over 5,000,000 characters, too long to outline or to select from\. This is its first 4; a larger max_chars returns more\.\]$/);
});

test("get_page_text checks json_paths itself, and asks for the raw text only when max_chars is given", async () => {
  const calls = [];
  const content = { call: async (tabId, frameId, op, args) => {
    calls.push(args);
    return { title: "", url: "https://x.test/", tag: "body", text: "{}", json: { mode: "whole", size: 2, unmatched: [] } };
  } };
  const run = (args) => pageTools({ api: {}, content }).get_page_text.run({ tab: { id: 1 }, args });
  await run({});
  await run({ max_chars: 500 });
  await run({ json_paths: ["a[].b"] });
  assert.deepEqual(calls.map(({ jsonPaths, raw, maxChars }) => [jsonPaths, raw, maxChars]), [[null, false, 50_000], [null, true, 500], [["a[].b"], false, 50_000]]);
  for (const bad of ["a", [], [""], [5], ["x".repeat(201)], Array.from({ length: 21 }, () => "a")]) {
    await assert.rejects(run({ json_paths: bad }), /json_paths takes 1 to 20 paths of at most 200 characters each/);
  }
  await assert.rejects(run({ json_paths: ["a"], ref_id: "ref_1" }), /can't be used with ref_id/);
  assert.equal(calls.length, 3);
});
