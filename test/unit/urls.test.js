import { test } from "node:test";
import assert from "node:assert/strict";
import { hidesPage, shownAddress, webPageError } from "../../extension/background/urls.js";

test("a page Claude can't use is shown by its scheme only, since a data: address is the page itself", () => {
  const cases = {
    "https://example.test/a?b=1": "https://example.test/a?b=1",
    "http://127.0.0.1:8080/": "http://127.0.0.1:8080/",
    "about:blank": "about:blank",
    "about:config": "about:config",
    "data:text/html,<p>secret</p>": "data:…",
    "file:///C:/Users/me/notes.txt": "file:…",
    "view-source:https://example.test/": "view-source:…",
    "blob:https://example.test/1": "blob:…",
    "": "(an address that could not be read)",
  };
  for (const [url, shown] of Object.entries(cases)) {
    assert.equal(shownAddress(url), shown, url);
    assert.equal(hidesPage(url), shown !== url, url);
  }
});

test("only http, https and about:blank pages can be used", () => {
  for (const url of ["https://example.test/", "http://example.test/", "about:blank"]) assert.equal(webPageError(url), null, url);
  assert.equal(webPageError("data:text/html,x"), "its address is data:…, and Claude can use only http and https pages");
  assert.equal(webPageError("about:config"), "its address is about:…, and Claude can use only http and https pages");
  assert.equal(webPageError("nonsense"), "its address could not be read");
});
