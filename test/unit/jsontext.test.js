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
});
