import test from "node:test";
import assert from "node:assert/strict";
import { createContent } from "../../extension/background/content.js";

test("a content call returns the page's value", async () => {
  const api = { tabs: { sendMessage: async () => ({ value: "ok" }) } };
  assert.equal(await createContent(api).call(1, 0, "dom.x"), "ok");
});

test("a page that never answers fails the call with a timeout instead of hanging", async () => {
  const api = { tabs: { sendMessage: () => new Promise(() => {}) } };
  await assert.rejects(createContent(api, { timeoutMs: 20 }).call(1, 0, "dom.x"), /^Error: The page did not respond to dom\.x within 0\.02s$/);
});

test("a page Firefox keeps add-ons out of says so, with advice for a JSON address opened before the tab joined", async () => {
  const api = (url) => ({
    runtime: { getManifest: () => ({ content_scripts: [{ js: ["content/router.js"] }] }) },
    tabs: {
      sendMessage: async () => { throw new Error("Could not establish connection. Receiving end does not exist."); },
      executeScript: async () => { throw new Error("Missing host permission for the tab"); },
      get: async () => ({ url }),
    },
  });
  await assert.rejects(createContent(api("https://api.example.test/feed.json")).call(1, 0, "text.pageText"),
    /^Error: Cannot access this page \(https:\/\/api\.example\.test\/feed\.json\): Firefox does not allow extensions here\. If this address returns JSON, it was opened before the tab joined this session: navigate to the same address again, and it will read as text\.$/);
  await assert.rejects(createContent(api("about:addons")).call(1, 0, "text.pageText"), /^Error: Cannot access this page \(about:addons\): Firefox does not allow extensions here\.$/);
});
