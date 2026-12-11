import test from "node:test";
import assert from "node:assert/strict";
import { LINK_CHARS, formatFind, parseRef, renderNode, renderTree, scoreNodes, shortLink } from "../../extension/background/tree.js";
import { loadContent, stubLayout } from "./helpers/dom.js";

const render = (w, args = {}) => renderTree(w.__cf.tree.build(args).nodes);

test("roles, names, refs and attributes follow the line format", () => {
  const w = loadContent(`<nav><a href="/home">Home</a></nav><main><h1>Sign in</h1><form>
    <label for="email">Email</label><input id="email" type="email" placeholder="you@example.com" value="a@b.c">
    <label><input type="checkbox" checked> Remember me</label>
    <button type="submit" disabled><span>Log in</span></button></form></main>`);
  const text = render(w);
  assert.match(text, /^navigation \[ref_\d+\]$/m);
  assert.match(text, /^ link "Home" \[ref_\d+\] href="https:\/\/example.test\/home"$/m);
  assert.match(text, /^ heading "Sign in" \[ref_\d+\]$/m);
  assert.match(text, /textbox "Email" \[ref_\d+\] type="email" placeholder="you@example.com" value="a@b.c"/);
  assert.match(text, /checkbox "Remember me" \[ref_\d+\] \(checked\) type="checkbox"/);
  assert.match(text, /button "Log in" \[ref_\d+\] \(disabled\) type="submit"/);
});

test("password, one-time-code and card values are redacted and hidden inputs skipped", () => {
  const w = loadContent(`<input type="password" value="hunter2"><input autocomplete="one-time-code" value="123456">
    <input autocomplete="cc-number" value="4111111111111111"><input type="hidden" value="csrf-token">
    <input autocomplete="billing cc-name" value="Ada Lovelace"><input autocomplete="CC-Number" value="5555444433332222">
    <select autocomplete="cc-exp-month"><option selected>01</option><option>02</option></select>`);
  const text = render(w);
  for (const secret of ["hunter2", "123456", "4111", "csrf-token", "Ada Lovelace", "5555"]) assert.ok(!text.includes(secret), secret);
  assert.equal(text.match(/value="\(sensitive value hidden\)"/g).length, 5);
  assert.match(text, /combobox "\(sensitive value hidden\)" \[ref_\d+\]/);
  assert.doesNotMatch(text, /option/);
});

test("select options are listed once under the select with selection and differing values", () => {
  const w = loadContent(`<label>Country <select><option value="us" selected>United States</option><option value="kr">Korea</option><option>Japan</option></select></label>`);
  const text = render(w);
  assert.match(text, /^label "Country" \[ref_\d+\]\n combobox "Country" \[ref_\d+\]\n  option "United States" \(selected\) value="us"\n  option "Korea" value="kr"\n  option "Japan"$/m);
});

test("refs are stable across builds and resolve to their elements", () => {
  const w = loadContent(`<button id="b">Press</button>`);
  const first = w.__cf.tree.build().nodes.find((n) => n.name === "Press").ref;
  w.document.body.insertAdjacentHTML("afterbegin", "<a href='#'>New link</a>");
  const second = w.__cf.tree.build().nodes.find((n) => n.name === "Press").ref;
  assert.equal(first, second);
  assert.equal(w.__cf.tree.resolve(first), w.document.getElementById("b"));
});

test("a build drops refs of elements that were removed, even if the element is attached again later", () => {
  const w = loadContent(`<button id="b">Press</button><a href="#">Other</a>`);
  const button = w.document.getElementById("b");
  const ref = w.__cf.tree.build().nodes.find((n) => n.name === "Press").ref;
  button.remove();
  w.__cf.tree.build();
  w.document.body.append(button);
  assert.throws(() => w.__cf.tree.resolve(ref), /not found/);
});

test("removed elements give a helpful stale-ref error", () => {
  const w = loadContent(`<button id="b">Press</button>`);
  const ref = w.__cf.tree.build().nodes[0].ref;
  w.document.getElementById("b").remove();
  assert.throws(() => w.__cf.tree.resolve(ref), new RegExp(`Element ${ref} not found — it may have been removed`));
  assert.throws(() => w.__cf.tree.resolve("ref_999"), /Element ref_999 not found/);
});

test("the interactive filter keeps only visible, on-screen controls", () => {
  const w = loadContent(`<button>On screen</button><button style="display:none">Hidden one</button>
    <button data-offscreen>Far below</button><p>Just a paragraph</p><button aria-hidden="true">Aria hidden</button>`);
  stubLayout(w);
  const text = render(w, { filter: "interactive" });
  assert.match(text, /button "On screen"/);
  assert.doesNotMatch(text, /Hidden one|Far below|Just a paragraph|Aria hidden/);
});

test("open shadow roots and same-origin iframes are traversed", () => {
  const w = loadContent(`<div id="host"></div><iframe id="f"></iframe>`);
  w.document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = "<button>Shadow button</button>";
  w.document.getElementById("f").contentDocument.body.innerHTML = "<a href='/in-frame'>Inside frame</a>";
  const text = render(w);
  assert.match(text, /button "Shadow button" \[ref_\d+\]/);
  assert.match(text, /^iframe \[ref_\d+\]\n link "Inside frame" \[ref_\d+\] href="https:\/\/example.test\/in-frame"$/m);
});

test("refId focuses on one subtree and the frame prefix marks refs", () => {
  const w = loadContent(`<nav id="n"><a href="/a">Alpha</a></nav><main><a href="/b">Beta</a></main>`);
  const navRef = w.__cf.tree.build().nodes.find((n) => n.role === "navigation").ref;
  const text = render(w, { refId: navRef });
  assert.match(text, /Alpha/);
  assert.doesNotMatch(text, /Beta/);
  const framed = loadContent(`<button>X-ray</button>`);
  assert.match(framed.__cf.tree.build({ framePrefix: "f7_" }).nodes[0].ref, /^f7_ref_\d+$/);
});

test("very large pages are capped at 10000 nodes with a truncation note", () => {
  const w = loadContent(`<ul>${"<li><a href='#'>item</a></li>".repeat(6000)}</ul>`);
  const started = Date.now();
  const result = w.__cf.tree.build();
  assert.equal(result.truncated, true);
  assert.equal(result.nodes.length, 10_000);
  assert.ok(Date.now() - started < 10_000, "tree build should finish quickly");
  const text = renderTree(result.nodes, { truncatedNodes: true });
  assert.match(text, /\[output truncated at \d+ of \d+ characters/);
  assert.match(text, /\[truncated at 10000 elements/);
});

test("renderTree truncates at a line boundary with a note", () => {
  const nodes = Array.from({ length: 100 }, (_, i) => ({ level: 0, role: "button", name: `Button ${i}`, ref: `ref_${i}` }));
  const text = renderTree(nodes, { maxChars: 200 });
  const [body] = text.split("\n[output truncated");
  assert.ok(body.length <= 200);
  assert.ok(body.endsWith("]"));
  assert.match(text, /\[output truncated at \d+ of \d+ characters\. Pass a larger max_chars/);
  assert.equal(renderTree([]), "(no elements matched)");
});

test("parseRef reads frame prefixes and rejects anything else", () => {
  assert.deepEqual(parseRef("ref_12"), { frameId: 0, ref: "ref_12" });
  assert.deepEqual(parseRef("f7_ref_3"), { frameId: 7, ref: "f7_ref_3" });
  assert.throws(() => parseRef("button"), /Invalid ref "button"/);
});

test("find ranks name matches first and formats hits", () => {
  const nodes = [
    { level: 0, role: "button", name: "Cancel", ref: "ref_1", interactive: true },
    { level: 0, role: "button", name: "Subscribe now", ref: "ref_2", interactive: true },
    { level: 0, role: "textbox", name: "Search", ref: "ref_3", placeholder: "Search products", interactive: true },
    { level: 0, role: "heading", name: "Subscribe to our newsletter", ref: "ref_4" },
    { level: 1, role: "option", name: "Subscribe" },
  ];
  assert.equal(scoreNodes(nodes, "subscribe button")[0].node.ref, "ref_2");
  assert.equal(scoreNodes(nodes, "search box")[0].node.ref, "ref_3");
  assert.ok(scoreNodes(nodes, "subscribe").every((hit) => hit.node.ref));
  assert.equal(scoreNodes(nodes, "zebra").length, 0);
  assert.match(formatFind(scoreNodes(nodes, "zebra"), "zebra"), /^No elements matched "zebra"/);
  assert.match(formatFind(scoreNodes(nodes, "cancel"), "cancel"), /^Found 1 element\(s\) matching "cancel", best first:\n\n- ref_1: button "Cancel"$/);
});

test("expanded, collapsed, selected and pressed states are shown", () => {
  const w = loadContent(`<button aria-expanded="false">Menu</button><button aria-expanded="true">Open menu</button>
    <div role="tab" aria-selected="true">Overview</div><button aria-pressed="true">Bold</button>
    <details open><summary>More</summary><p>Hidden text</p></details><details><summary>Less</summary></details>`);
  const text = render(w);
  assert.match(text, /button "Menu" \[ref_\d+\] \(collapsed\)/);
  assert.match(text, /button "Open menu" \[ref_\d+\] \(expanded\)/);
  assert.match(text, /tab "Overview" \[ref_\d+\] \(selected\)/);
  assert.match(text, /button "Bold" \[ref_\d+\] \(pressed\)/);
  assert.match(text, /button "More" \[ref_\d+\] \(expanded\)/);
  assert.match(text, /button "Less" \[ref_\d+\] \(collapsed\)/);
});

test("links show their resolved absolute URL", () => {
  const w = loadContent(`<a href="../docs/start?x=1#top">Start</a><a href="https://other.test/">Other</a>`, ["tree.js"], { url: "https://example.test/app/page" });
  const text = render(w);
  assert.match(text, /link "Start" \[ref_\d+\] href="https:\/\/example\.test\/docs\/start\?x=1#top"/);
  assert.match(text, /link "Other" \[ref_\d+\] href="https:\/\/other\.test\/"/);
});

// Phase 5b, item 9: find's ranking.
const button = (ref, name, extra = {}) => ({ level: 0, role: "button", name, ref, interactive: true, ...extra });
const refs = (nodes, query) => scoreNodes(nodes, query).map((hit) => hit.node.ref);

test("find: a query that names the role as well as the name puts the element with that whole name first", () => {
  const nodes = [button("r1", "Done editing"), button("r2", "Done"), { level: 0, role: "heading", name: "Done" }];
  assert.deepEqual(refs(nodes, "Done button"), ["r2", "r1"]);
  // "search box": "box" names the search box's role, "search" is a word of its name, so both stay first.
  const search = [{ level: 0, role: "link", name: "Search tips", ref: "r1" }, { level: 0, role: "searchbox", name: "Search", ref: "r2", interactive: true }, { level: 0, role: "textbox", name: "Search", ref: "r3", interactive: true }];
  assert.deepEqual(refs(search, "search box").slice(0, 2), ["r2", "r3"]);
  // "Menu" is a role word for a combobox, but here it is the button's name.
  assert.deepEqual(refs([button("r1", "Main menu"), button("r2", "Menu")], "Menu"), ["r2", "r1"]);
});

test("find: words match whole, or as the start of a word from three letters on, so \"l\" doesn't match every name with an l", () => {
  const nodes = [{ level: 0, role: "link", name: "Size guide", ref: "r1" }, { level: 0, role: "radio", name: "XL", ref: "r2" }, { level: 0, role: "radio", name: "L", ref: "r3" }, button("r4", "Close all")];
  const hits = scoreNodes(nodes, "L size");
  // The radio named just "L" has all of its words in the query; "Size guide" has half.
  assert.deepEqual(hits.map((hit) => hit.node.ref), ["r3", "r1"]);
  assert.equal(hits.partial, true);
  assert.match(formatFind(hits, "L size"), /No element had all the words of the query; these have some of them\.$/);
  assert.deepEqual(refs([button("r1", "Comments (12)"), button("r2", "Common questions")], "comment"), ["r1"]);
});

test("find: the some-words group is dropped when an element has every word, as for \"Purchased before bought\"", () => {
  const nodes = Array.from({ length: 20 }, (_, i) => ({ level: 0, role: "generic", name: "Arrives before Christmas", ref: `r${i}` }));
  nodes.push(button("buy", "Bought before"), { level: 0, role: "generic", name: "Purchased before: bought 2 times", ref: "best" });
  const hits = scoreNodes(nodes, "Purchased before bought");
  assert.deepEqual(hits.map((hit) => hit.node.ref), ["best"]);
  assert.equal(hits.partial, false);
  // With nothing better on the page, the some-words group comes back, best first, with the note.
  const only = scoreNodes(nodes.slice(0, 20).concat(button("buy", "Bought before")), "Purchased before bought");
  assert.equal(only[0].node.ref, "buy");
  assert.equal(only.length, 20);
  assert.equal(only.partial, true);
});

test("find: shown elements come first, hidden ones are kept, last and marked", () => {
  const nodes = [button("r1", "Done", { hidden: true }), button("r2", "Done", { hidden: true }), button("r3", "Done editing"), button("r4", "Done")];
  const hits = scoreNodes(nodes, "Done button");
  assert.deepEqual(hits.map((hit) => hit.node.ref), ["r4", "r3", "r1", "r2"]);
  const text = formatFind(hits, "Done button");
  assert.match(text, /- r1: button "Done" \(hidden\)/);
  assert.match(text, /Elements marked \(hidden\) aren't shown on the page now/);
  // Hidden elements in a better group don't drop shown ones in the some-words group.
  const partial = scoreNodes([button("r1", "Done", { hidden: true }), button("r2", "Done editing")], "Done now");
  assert.deepEqual(partial.map((hit) => hit.node.ref), ["r2", "r1"]);
});

test("find: a query of role words alone, or of short words alone, still finds elements", () => {
  const nodes = [{ level: 0, role: "searchbox", ref: "r1", interactive: true }, button("r2", "On"), button("r3", "Done"), button("r4", "+")];
  assert.deepEqual(refs(nodes, "search box"), ["r1"]);
  assert.deepEqual(refs(nodes, "On"), ["r2"]);
  assert.deepEqual(refs(nodes, "+"), ["r4"]);
  // The placeholder, link, type and value count below the name.
  const attrs = [{ level: 0, role: "textbox", ref: "r1", placeholder: "Email address", interactive: true }, { level: 0, role: "textbox", name: "Email address", ref: "r2", interactive: true }];
  assert.deepEqual(refs(attrs, "email address"), ["r2", "r1"]);
});

test("find shortens long links to their origin and path and says so; read_page keeps them whole unless asked", () => {
  const long = `https://www.amazon.example/Organic-Cotton-T-Shirt/dp/B0C0000001/ref=sr_1_1?crid=2Q8M3XTZ5VQ1&dib=${"x".repeat(150)}&sr=8-1`;
  assert.equal(shortLink(long), "https://www.amazon.example/Organic-Cotton-T-Shirt/dp/B0C0000001/ref=sr_1_1…");
  // A link that fits keeps its query, which can name the page; one whose path alone is too long is cut and marked.
  assert.equal(shortLink("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(shortLink(`https://example.com/${"a".repeat(200)}`).length, LINK_CHARS + 1);
  assert.equal(shortLink(`https://example.com/a#${"b".repeat(120)}`), "https://example.com/a…");
  const node = { level: 0, role: "link", name: "Organic cotton T-shirt", ref: "r1", href: long };
  assert.match(formatFind(scoreNodes([node], "organic cotton"), "organic cotton"), /href="https:\/\/www\.amazon\.example\/Organic-Cotton-T-Shirt\/dp\/B0C0000001\/ref=sr_1_1…"\n\nLinks ending in … are shortened; read_page with the element's ref as ref_id shows them whole\.$/);
  assert.ok(renderNode(node).includes(long));
  assert.ok(renderNode(node, { fullLinks: false }).endsWith('ref=sr_1_1…"'));
});

test("the tree marks elements that aren't shown, lists a hidden radio by its shown label, and skips hidden frames", () => {
  const w = loadContent(`<div style="display:none"><button>Done</button></div><button>Done</button>
    <input type="radio" id="l" style="display:none"><label for="l">L</label>
    <input type="radio" id="m" style="opacity:0"><label for="m">M</label>
    <input type="radio" id="gone" style="display:none"><label for="gone" style="display:none">XS</label>
    <div style="visibility:hidden"><a href="/x">Invisible</a></div>
    <iframe id="f" style="display:none"></iframe>`);
  w.document.getElementById("f").contentDocument.body.innerHTML = "<button>In a hidden frame</button>";
  stubLayout(w);
  const all = render(w);
  assert.match(all, /^button "Done" \[ref_\d+\] \(hidden\)$/m);
  assert.match(all, /^button "Done" \[ref_\d+\]$/m);
  assert.match(all, /^radio "L" \[ref_\d+\] type="radio"$/m);
  assert.match(all, /^radio "M" \[ref_\d+\] type="radio"$/m);
  assert.match(all, /^radio "XS" \[ref_\d+\] \(hidden\) type="radio"$/m);
  assert.match(all, /link "Invisible" \[ref_\d+\] \(hidden\)/);
  assert.match(all, /button "In a hidden frame" \[ref_\d+\] \(hidden\)/);
  const interactive = render(w, { filter: "interactive" });
  assert.deepEqual(interactive.split("\n").map((line) => /^\s*(\w+) "([^"]*)"/.exec(line)?.slice(1).join(" ")), ["button Done", "radio L", "radio M"]);
});
