import test from "node:test";
import assert from "node:assert/strict";
import { loadContent } from "./helpers/dom.js";

const text = () => loadContent("", ["text.js"]).__cf.text;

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
    <div style="display:none"><p>Gone</p></div><div style="display:contents"><p>Contents</p></div>`, ["text.js"]);
  // A <p> takes a blank line on each side. The div with text of its own is read whole, through the stub, so its <br> is lost.
  assert.equal(w.__cf.text.pageText().text, "First paragraph\n\nSecond\n\nThirdFourth\ninline run\n\nContents");
});
