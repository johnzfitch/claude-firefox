import test from "node:test";
import assert from "node:assert/strict";
import { asPlainText, createJsonText } from "../../extension/background/jsontext.js";

const type = (value, extra = []) => [{ name: "Date", value: "x" }, { name: "Content-Type", value }, ...extra];

test("JSON types become plain text with their charset, and everything else is left alone", () => {
  assert.deepEqual(asPlainText(type("application/json"))[1], { name: "Content-Type", value: "text/plain; charset=utf-8" });
  assert.deepEqual(asPlainText(type("text/json; charset=ISO-8859-1"))[1], { name: "Content-Type", value: "text/plain; charset=ISO-8859-1" });
  assert.deepEqual(asPlainText(type("application/ld+json"))[1].value, "text/plain; charset=utf-8");
  assert.deepEqual(asPlainText(type("APPLICATION/VND.API+JSON;profile=x"))[1].value, "text/plain; charset=utf-8");
  for (const other of ["text/html", "application/jsonp", "application/javascript", "text/plain"]) assert.equal(asPlainText(type(other)), null, other);
  // The JSON Lines types Firefox's viewer opens, and spellings it doesn't.
  for (const lines of ["application/jsonl", "application/x-ndjson", "application/jsonlines", "text/jsonl; charset=utf-8"]) assert.equal(asPlainText(type(lines))[1].value, "text/plain; charset=utf-8", lines);
  for (const other of ["application/ndjson", "application/x-jsonlines", "application/json-seq", "text/x-ndjson", "application/jsonlish"]) assert.equal(asPlainText(type(other)), null, other);
  assert.equal(asPlainText([{ name: "Date", value: "x" }]), null);
  assert.equal(asPlainText(type("application/json", [{ name: "Content-Disposition", value: 'attachment; filename="a.json"' }])), null);
  assert.notEqual(asPlainText(type("application/json", [{ name: "Content-Disposition", value: "inline" }])), null);
});

test("only a session's tabs get the change", async () => {
  const owned = new Set([7]);
  const owners = { sessionOf: async (tabId) => (owned.has(tabId) ? "s" : null) };
  const { onHeadersReceived } = createJsonText({ api: {}, owners });
  const responseHeaders = type("application/json");
  assert.equal((await onHeadersReceived({ tabId: 7, responseHeaders })).responseHeaders[1].value, "text/plain; charset=utf-8");
  assert.deepEqual(await onHeadersReceived({ tabId: 8, responseHeaders }), {});
  assert.deepEqual(await onHeadersReceived({ tabId: -1, responseHeaders }), {});
  const failing = createJsonText({ api: {}, owners: { sessionOf: async () => { throw new Error("gone"); } } });
  assert.deepEqual(await failing.onHeadersReceived({ tabId: 7, responseHeaders }), {});
  const throwing = createJsonText({ api: {}, owners: { sessionOf: () => { throw new Error("gone"); } } });
  assert.deepEqual(await throwing.onHeadersReceived({ tabId: 7, responseHeaders }), {});
});

test("a response that isn't JSON is answered at once, without a promise or a look at whose tab it is", () => {
  let asked = 0;
  const { onHeadersReceived } = createJsonText({ api: {}, owners: { sessionOf: async () => { asked += 1; return "s"; } } });
  for (const details of [{ tabId: 7, responseHeaders: type("text/html") }, { tabId: -1, responseHeaders: type("application/json") }, { tabId: 7 }]) {
    const answer = onHeadersReceived(details);
    assert.equal(typeof answer.then, "undefined");
    assert.deepEqual(answer, {});
  }
  assert.equal(asked, 0);
  assert.equal(typeof onHeadersReceived({ tabId: 7, responseHeaders: type("application/json") }).then, "function");
});
