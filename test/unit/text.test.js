import test from "node:test";
import assert from "node:assert/strict";
import { loadContent } from "./helpers/dom.js";

const text = () => loadContent("", ["json.js", "text.js"]).__cf.text;

test("the walk's items become text as innerText assembles it: the largest break of a run, none at the ends", () => {
  const { assemble } = text();
  assert.equal(assemble([1, "a", 1, 2, 1, "b", 1]), "a\n\nb");
  assert.equal(assemble([2, "", 1, "a", " ", "", "b", 2]), "a b");
  assert.equal(assemble(["a", "\n", "b", 1, 1, "c"]), "a\nb\nc");
  assert.equal(assemble([1, 2, 1]), "");
  // Whitespace between blocks is dropped; between pieces of text on one line it is one space.
  assert.equal(assemble([1, "a", 1, " ", 1, "b", 1]), "a\nb");
  assert.equal(assemble(["a", " ", " ", "b"]), "a b");
  assert.equal(assemble([" ", "a", " ", 1]), "a");
});

test("page text is normalized as before: spaces collapsed, at most one blank line", () => {
  const { normalize } = text();
  assert.equal(normalize("  a \t b \n\n\n\n c  \n d "), "a b\n\nc\nd");
});

test("the walk reads block by block: paragraphs in a div come apart even where innerText has no layout", () => {
  // The test DOM's innerText is the text content, with no line breaks, so only the walk can put these on separate lines.
  const w = loadContent(`<div><p>First paragraph</p><p>Second</p><div>Third<br>Fourth</div><span>inline</span> <b>run</b></div>
    <div style="display:none"><p>Gone</p></div><div style="display:contents"><p>Contents</p></div>`, ["json.js", "text.js"]);
  // A <p> takes a blank line on each side. The div with text of its own is read whole, through the stub, so its <br> is lost.
  assert.equal(w.__cf.text.pageText().text, "First paragraph\n\nSecond\n\nThirdFourth\ninline run\n\nContents");
});

test("text with a level is indented two spaces a line, from wherever its lines start", () => {
  const { assemble, normalize } = text();
  assert.equal(normalize(assemble([{ text: "top", level: 0 }, 1, { text: "reply\nsecond line", level: 2 }, 2, { text: "back", level: 0 }])), "top\n    reply\n    second line\n\nback");
  // Blank lines inside indented text stay blank, and runs of them still collapse.
  assert.equal(normalize(assemble([{ text: "a\n\n\n\nb", level: 2 }])), "    a\n\n    b");
  // Text that continues a line keeps it unindented.
  assert.equal(normalize(assemble([{ text: "a", level: 1 }, " ", { text: "b", level: 1 }])), "  a b");
});

const read = (html) => loadContent(html, ["tree.js", "json.js", "text.js"]).__cf.text.pageText();

test("blockquotes and nested articles are indented, and nesting is kept within eight levels", () => {
  const page = read(`<main><p>Top</p><blockquote><p>Quoted</p><blockquote><p>Deeper</p></blockquote></blockquote>
    <article><p>Post</p><article><p>Reply</p></article></article></main>`);
  assert.equal(page.text, "Top\n\n  Quoted\n\n    Deeper\n\nPost\n\n  Reply");
  const deep = `${"<blockquote>".repeat(12)}<p>Bottom</p>${"</blockquote>".repeat(12)}`;
  assert.equal(read(`<main><p>Top</p>${deep}</main>`).text, `Top\n\n${"  ".repeat(8)}Bottom`);
});

test("plain divs built alike and nested in each other are indented, as old Reddit nests comments", () => {
  const thing = (n, inner = "") => `<div class="thing comment id-${n}"><p class="parent"></p><div class="entry"><p>Comment ${n}</p></div><div class="child">${inner}</div></div>`;
  const page = read(`<main>${thing(1, thing(2, thing(3)) + thing(4))}${thing(5)}</main>`);
  assert.equal(page.text, "Comment 1\n\n  Comment 2\n\n    Comment 3\n\n  Comment 4\n\nComment 5");
});

test("rows that only share utility classes are not indented, as on Amazon", () => {
  const row = (inner) => `<div class="a-row a-size-base a-color-secondary">${inner}</div>`;
  const page = read(`<main>${row(`<div><p>Price</p></div>${row(`<p>Arrives before Christmas</p>${row("<p>FREE delivery</p>")}`)}`)}</main>`);
  assert.equal(page.text, "Price\n\nArrives before Christmas\n\nFREE delivery");
});

test("a row of three or more short links with nothing between them is folded; other links are kept", () => {
  const page = read(`<main><p>Text</p><div><a href="/1">save</a> <a href="/2">report</a> <a href="/3">reply</a></div>
    <div><a href="/a">two</a> <a href="/b">links</a></div><div><a href="/x">one</a> and <a href="/y">two</a> and <a href="/z">three</a></div></main>`);
  assert.equal(page.text, "Text\n\n[3 links]\ntwo links\none and two and three");
});

test("aria-hidden text is skipped when a sibling says the same, and kept otherwise", () => {
  const page = read(`<main><div class="price"><span>$16.24</span><span aria-hidden="true"><span>$16</span><span>.</span><span>24</span></span></div>
    <div><span aria-hidden="true">Only here</span></div><div style="display:contents" aria-hidden="true">No box</div>
    <div><p>Then</p><span style="display:none">Kept</span><span aria-hidden="true">Kept</span></div></main>`);
  // A copy whose sibling isn't drawn is the only one shown, so it stays. (The <p> makes the walk visit each span.)
  assert.equal(page.text, "$16.24\nOnly here\nNo box\n\nThen\n\nKept");
});

test("with no main element, navigation, sidebars and footers are left out and named with refs", () => {
  const page = read(`<nav><a href="/">Home</a></nav><div role="navigation">Menu</div><p>Body text</p><aside>Side</aside><footer>Foot</footer>`);
  assert.equal(page.text, "Body text");
  assert.deepEqual(JSON.parse(JSON.stringify(page.leftOut.map(({ kind, length }) => [kind, length]))), [["navigation", 4], ["navigation", 4], ["sidebar", 4], ["footer", 4]]);
  assert.ok(page.leftOut.every(({ ref }) => /^ref_\d+$/.test(ref)));
  // With a main element nothing is left out.
  assert.equal(read(`<nav>Home</nav><main><p>Body</p></main>`).leftOut.length, 0);
});
