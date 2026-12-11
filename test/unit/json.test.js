import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { loadContent } from "./helpers/dom.js";

const json = () => loadContent("", ["json.js"]).__cf.json;
const plain = (value) => JSON.parse(JSON.stringify(value));
const FEED = JSON.stringify({
  products: [1, 2, 3].map((i) => ({
    id: 7000 + i,
    handle: `short-${i}`,
    body_html: "<p>".padEnd(900, "x"),
    tags: ["mesh", `drop-${i}`],
    variants: ["S", "M"].map((size, v) => ({ id: i * 10 + v, title: size, available: (i + v) % 2 === 0, price: "61.00" })),
  })),
});

test("a path is keys joined by dots, with [] or [n] after a key or at the start", () => {
  const { parsePath } = json();
  assert.deepEqual(plain(parsePath("products[].variants[3].price")), [{ key: "products" }, { all: true }, { key: "variants" }, { index: 3 }, { key: "price" }]);
  assert.deepEqual(plain(parsePath("[].a b")), [{ all: true }, { key: "a b" }]);
  assert.deepEqual(plain(parsePath("grid[0][]")), [{ key: "grid" }, { index: 0 }, { all: true }]);
  for (const bad of ["", ".a", "a.", "a..b", "a.[]", "a[]b", "a[x]", "a[", "a]", "a[*]", "a[-1]"]) {
    assert.throws(() => parsePath(bad), /is not a path\. Write keys joined by dots/, bad);
  }
});

test("a selection keeps the document's nesting with only the chosen keys, one array item to a line", () => {
  const { select, parse } = json();
  const got = select(parse(FEED), ["products[].handle", "products[].tags", "products[].variants[].available"]);
  assert.equal(got.text, [
    '{"products":[',
    '{"handle":"short-1","tags":["mesh","drop-1"],"variants":[{"available":false},{"available":true}]},',
    '{"handle":"short-2","tags":["mesh","drop-2"],"variants":[{"available":true},{"available":false}]},',
    '{"handle":"short-3","tags":["mesh","drop-3"],"variants":[{"available":false},{"available":true}]}',
    "]}",
  ].join("\n"));
  assert.equal(got.unmatched.length, 0);
  // Every line but the brackets parses, and the whole is JSON.
  assert.equal(JSON.parse(got.text).products.length, 3);
});

test("a path that matches nothing is named, and an array without [] doesn't match", () => {
  const { select, parse } = json();
  const got = select(parse(FEED), ["products.handle", "products[].nope", "products[9].id", "products[].id"]);
  assert.deepEqual(plain(got.unmatched), ["products.handle", "products[].nope", "products[9].id"]);
  assert.equal(got.text, '{"products":[\n{"id":7001},\n{"id":7002},\n{"id":7003}\n]}');
  const none = select(parse(FEED), ["nothing"]);
  assert.equal(none.text, "");
  assert.deepEqual(plain(none.unmatched), ["nothing"]);
});

test("items read with [] keep their places when they lack the key; [n] alone lists only the chosen items", () => {
  const { select, parse } = json();
  const doc = parse('{"rows":[{"a":1},{"b":2},"text",[5],{"a":3}]}');
  assert.equal(select(doc, ["rows[].a"]).text, '{"rows":[\n{"a":1},\n{},\nnull,\n[],\n{"a":3}\n]}');
  assert.equal(select(doc, ["rows[4].a", "rows[1]"]).text, '{"rows":[\n{"b":2},\n{"a":3}\n]}');
  // [] and [n] together: every item by the [] path, and item 1 with its own as well.
  assert.equal(select(doc, ["rows[].a", "rows[1].b"]).text, '{"rows":[\n{"a":1},\n{"b":2},\nnull,\n[],\n{"a":3}\n]}');
  // A whole part and a piece of it: the whole part wins.
  assert.equal(select(doc, ["rows[0]", "rows[0].a", "rows[]"]).unmatched.length, 0);
  assert.equal(select(parse('{"a":{"b":1,"c":2}}'), ["a", "a.b"]).text, '{"a":{"b":1,"c":2}}');
  // A top-level array.
  assert.equal(select(parse('[{"a":1,"b":2},{"a":3}]'), ["[].a"]).text, '[\n{"a":1},\n{"a":3}\n]');
  assert.equal(select(parse('[{"a":1,"b":2},{"a":3}]'), ["[1]"]).text, '[\n{"a":3}\n]');
});

test("only a plain object's own keys and an array's items are matched, and a key named __proto__ is kept", () => {
  const { select, parse } = json();
  const doc = parse('{"list":[1,2],"obj":{"x":1},"__proto__":{"polluted":true},"text":"abc"}');
  for (const path of ["list.length", "obj.constructor", "obj.toString", "text.length", "text[0]", "obj[0]", "list.0"]) {
    assert.deepEqual(plain(select(doc, [path]).unmatched), [path], path);
  }
  assert.equal(select(doc, ["__proto__.polluted", "obj.x"]).text, '{"obj":{"x":1},"__proto__":{"polluted":true}}');
  assert.equal({}.polluted, undefined);
});

test("numbers come back as they were written, digit for digit", () => {
  const { select, parse } = json();
  const doc = parse('{"id":90071992547409931,"items":[{"id":12345678901234567890,"price":19.90,"n":1e3,"ok":7}]}');
  assert.equal(select(doc, ["id", "items[].id", "items[].price", "items[].n", "items[].ok"]).text, '{"id":90071992547409931,"items":[\n{"id":12345678901234567890,"price":19.90,"n":1e3,"ok":7}\n]}');
});

const exampleOf = (text) => JSON.parse(/for example (\[.*?\]): keys joined/.exec(text)[1]);

test("the outline lists keys to three levels as paths with types, a shortened sample, and an example that works", () => {
  const { outline, parse, select } = json();
  const doc = parse(FEED);
  const text = outline(doc, FEED.length);
  assert.match(text, new RegExp(`^This JSON document has ${FEED.length.toLocaleString("en-US")} characters, so it is shown as an outline`));
  for (const line of ["products: array of 3 objects", "products[].id: number", "products[].body_html: string of 900 characters", "products[].tags: array of 2 strings", "products[].variants: array of 2 objects", "products[].variants[].available: boolean"]) {
    assert.ok(text.split("\n").includes(line), `${line}\n${text}`);
  }
  assert.match(text, /^First item of products, shortened: \{"id":7001,"handle":"short-1","body_html":"<p>x{37}…","tags":\["mesh","… 1 more"\],"variants":\[\{"id":10,/m);
  assert.deepEqual(exampleOf(text), ["products[].id", "products[].handle"]);
  const got = select(doc, exampleOf(text));
  assert.equal(got.unmatched.length, 0);
  assert.match(got.text, /\{"id":7001,"handle":"short-1"\}/);
  assert.match(text, /Passing max_chars instead returns the raw text\.$/);
});

test("the outline is bounded and says what it can't name, whatever the document's shape", () => {
  const { outline, parse, select } = json();
  // An object keyed by thousands of ids.
  const byId = parse(JSON.stringify(Object.fromEntries(Array.from({ length: 5000 }, (unused, i) => [`id${i}`, { name: `n${i}`, deep: { deeper: { deepest: 1 } } }]))));
  const big = outline(byId, 1);
  assert.ok(big.split("\n").length < 100, String(big.split("\n").length));
  assert.match(big, /… and 4,970 more keys|outline cut at 80 lines/);
  assert.equal(select(byId, exampleOf(big)).unmatched.length, 0);
  // A top-level array, a document with no arrays, and a scalar.
  const list = outline(parse('[{"a":1,"b":{"c":"x"}},{"a":2}]'), 1);
  assert.match(list, /^\(the whole document\): array of 2 objects$/m);
  assert.match(list, /^\[\]\.b\.c: string$/m);
  assert.match(list, /^First item of the document, shortened: \{"a":1,"b":\{"c":"x"\}\}$/m);
  assert.deepEqual(exampleOf(list), ["[].a", "[].b.c"]);
  assert.deepEqual(exampleOf(outline(parse('{"a":{"b":1},"c":"x"}'), 1)), ["a.b", "c"]);
  // A list of plain values: the example takes one item, not the whole list.
  assert.deepEqual(exampleOf(outline(parse('["a","b","c"]'), 1)), ["[0]"]);
  assert.deepEqual(exampleOf(outline(parse('{"tags":["a","b"]}'), 1)), ["tags[]"]);
  assert.doesNotMatch(outline(parse('"just a long string"'), 1), /for example/);
  // Keys that can't be written in a path.
  const odd = outline(parse('{"a.b":1,"c[0]":{"x":1},"":2,"fine":3}'), 1);
  assert.match(odd, /^"a\.b": number$/m);
  assert.match(odd, /Keys that contain a dot or a bracket, or are empty, can't be named in json_paths: "a\.b", "c\[0\]", ""\./);
  assert.deepEqual(exampleOf(odd), ["fine"]);
  // Mixed and empty arrays.
  assert.match(outline(parse('{"m":[1,"a"],"e":[],"one":[{}]}'), 1), /^m: array of 2 values of mixed types\ne: empty array\none: array of 1 object$/m);
});

const page = (contentType, text, pre = true) => {
  const el = { tagName: "PRE", textContent: text };
  return { contentType, body: pre ? { children: [el], firstElementChild: el, textContent: `${text}` } : { children: [], firstElementChild: null, textContent: text } };
};

test("a page is read as JSON only when it is plain text or a JSON type and all of it parses", () => {
  const { read } = json();
  assert.equal(read({}, page("text/html", '{"a":1}')), null);
  assert.equal(read({}, page("text/plain", "just some text")), null);
  assert.equal(read({}, page("text/plain", '{"a":1} trailing')), null);
  assert.deepEqual(plain(read({}, page("text/plain", ' {"a":1}\n'))), { mode: "whole", size: 9, text: '{"a":1}' });
  assert.equal(read({}, page("application/json", '{"a":1}', false)).mode, "whole");
  assert.equal(read({}, page("application/vnd.api+json", "[1]")).mode, "whole");
});

test("a short document comes back whole, a long one outlined, and max_chars or json_paths decide otherwise", () => {
  const { read } = json();
  const doc = page("text/plain", FEED);
  assert.equal(read({}, doc).mode, "outline");
  // A document just over the limit with many keys and little in them: its outline would be no shorter, so it comes whole.
  const wide = JSON.stringify(Object.fromEntries(Array.from({ length: 28 }, (unused, i) => [`key_number_${i}`, { a: i, b: { c: "x".repeat(40) } }])));
  assert.ok(wide.length > 2000 && wide.length < 2600, String(wide.length));
  assert.deepEqual([read({}, page("text/plain", wide)).mode, read({}, page("text/plain", wide)).text], ["whole", wide]);
  // The raw text, spaces inside strings and all.
  const spaced = JSON.stringify({ text: "two  spaces", pad: "y".repeat(2100) });
  assert.equal(read({ raw: true }, page("text/plain", spaced)).text, spaced);
  const chosen = read({ paths: ["products[0].handle"] }, doc);
  assert.equal(chosen.mode, "selection");
  assert.equal(chosen.text, '{"products":[\n{"handle":"short-1"}\n]}');
  // A path that isn't one is an error; a selection on a page that isn't JSON is left to the caller.
  assert.throws(() => read({ paths: ["a..b"] }, doc), /is not a path/);
  assert.equal(read({ paths: ["a"] }, page("text/html", "{}")), null);
});

test("a document over the limit isn't parsed: its start comes back, to max_chars", () => {
  const { read } = json();
  const huge = `[${'"0123456789",'.repeat(400_000)}"end"]`;
  const got = read({ maxChars: 300 }, page("text/plain", huge));
  assert.deepEqual([got.mode, got.size, got.limit, got.text.length], ["large", huge.length, 5_000_000, 300]);
  assert.equal(read({ paths: ["[0]"], maxChars: 300 }, page("text/plain", huge)).mode, "large");
  assert.equal(read({}, page("text/plain", "x".repeat(5_000_001))), null);
});

test("a browser without exact numbers says a long number may be rounded, in the outline and in a selection", () => {
  const w = loadContent("", []);
  const { rawJSON } = w.JSON;
  delete w.JSON.rawJSON;
  try {
    w.eval(fs.readFileSync(new URL("../../extension/content/json.js", import.meta.url), "utf8"));
    const { read } = w.__cf.json;
    const doc = page("text/plain", JSON.stringify({ items: [{ id: 1, note: "n".repeat(2100) }] }).replace('"id":1', '"id":90071992547409931'));
    assert.equal(read({ paths: ["items[].id"] }, doc).rounded, true);
    assert.equal(read({}, doc).rounded, true);
    assert.equal(read({ paths: ["items[].id"] }, page("text/plain", '{"items":[{"id":123456789012345}]}')).rounded, false);
  } finally {
    w.JSON.rawJSON = rawJSON;
  }
});
