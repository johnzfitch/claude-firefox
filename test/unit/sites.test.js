import test from "node:test";
import assert from "node:assert/strict";
import { MAX_SITES, SITES_KEY, SITES_PAGE, cleanPolicy, createSitePolicy, createSiteSettings, normalizeSite, siteCovers, webHost } from "../../extension/background/sites.js";
import { createOwners } from "../../extension/background/owners.js";
import { createSiteFilter } from "../../extension/background/sitefilter.js";
import { fakeStorage } from "./helpers/storage.js";

test("an entry becomes the host name it stands for", () => {
  const cases = {
    "example.com": "example.com",
    "  Example.COM.  ": "example.com",
    "https://www.Example.com/path?q=1#x": "www.example.com",
    "http://example.com:8080": "example.com",
    "*.example.com": "example.com",
    "example.com/login": "example.com",
    "bücher.de": "xn--bcher-kva.de",
    "127.0.0.1": "127.0.0.1",
    "[::1]": "[::1]",
    "::1": "[::1]",
    "2001:DB8::1": "[2001:db8::1]",
    "example.com:8080": "example.com",
    localhost: "localhost",
  };
  for (const [input, host] of Object.entries(cases)) assert.equal(normalizeSite(input), host, input);
  for (const input of ["", "   ", "two words", "ftp://example.com", "file:///etc/passwd", "moz-extension://x/y", "http://", "http://::1", "::g", "1::2::3", "x".repeat(301)]) assert.throws(() => normalizeSite(input), Error, input);
});

test("a site covers itself and its subdomains, on a dot boundary, and an IP address only itself", () => {
  assert.equal(siteCovers("bank.test", "bank.test"), true);
  assert.equal(siteCovers("bank.test", "www.bank.test"), true);
  assert.equal(siteCovers("bank.test", "a.b.bank.test"), true);
  assert.equal(siteCovers("bank.test", "notbank.test"), false);
  assert.equal(siteCovers("bank.test", "bank.test.evil"), false);
  assert.equal(siteCovers("2.3.4.5", "1.2.3.4.5"), false);
  assert.equal(siteCovers("10.0.0.1", "10.0.0.1"), true);
});

test("webHost reads http and https addresses only, ignoring the port and a trailing dot", () => {
  assert.equal(webHost("https://WWW.bank.test.:8443/x"), "www.bank.test");
  assert.equal(webHost("http://user:pw@bank.test/"), "bank.test");
  for (const url of ["about:blank", "moz-extension://x/y", "data:text/html,x", "blob:https://bank.test/1", "not a url"]) assert.equal(webHost(url), null, url);
});

test("a stored list is cleaned: unknown modes, bad entries and duplicates are dropped", () => {
  assert.deepEqual(cleanPolicy({ mode: "weird", sites: ["Bank.test", "bank.test", null, "", "two words", "https://mail.test/x"] }), { mode: "block", sites: ["bank.test", "mail.test"] });
  assert.deepEqual(cleanPolicy(undefined), { mode: "block", sites: [] });
  assert.equal(cleanPolicy({ sites: Array.from({ length: MAX_SITES + 20 }, (_, i) => `s${i}.test`) }).sites.length, MAX_SITES);
});

test("block mode refuses listed sites and their subdomains; allow mode refuses everything else", async () => {
  const policy = createSitePolicy(fakeStorage({ [SITES_KEY]: { mode: "block", sites: ["bank.test"] } }));
  await policy.ready;
  assert.equal(policy.open, false);
  assert.equal(policy.refusal("https://login.bank.test/x"), "bank.test is on your list of sites Claude may not use");
  assert.equal(policy.refusal("https://news.test/"), null);
  assert.equal(policy.refusal("about:blank"), null);
  await policy.set({ mode: "allow", sites: ["docs.test"] });
  assert.equal(policy.refusal("https://docs.test/a"), null);
  assert.equal(policy.refusal("https://api.docs.test/a"), null);
  assert.equal(policy.refusal("https://news.test/"), "news.test is not on your list of sites Claude may use");
  assert.equal(policy.refusal("about:blank"), null);
  await policy.set({ mode: "block", sites: [] });
  assert.equal(policy.open, true);
});

test("until the list loads, and when it can't be read, every web address is refused", async () => {
  let release;
  const storage = { get: () => new Promise((resolve) => { release = resolve; }), set: async () => {} };
  const policy = createSitePolicy(storage);
  await Promise.resolve();
  assert.equal(policy.open, false);
  assert.equal(policy.refusal("https://news.test/"), "your site list could not be read");
  release({});
  await policy.ready;
  assert.equal(policy.refusal("https://news.test/"), null);
  const broken = createSitePolicy({ get: async () => { throw new Error("disk"); }, set: async () => {} });
  await broken.ready;
  assert.equal(broken.refusal("https://news.test/"), "your site list could not be read");
  assert.equal(broken.get(), null);
});

test("changes are kept in storage and survive a reload", async () => {
  const storage = fakeStorage();
  const policy = createSitePolicy(storage);
  await policy.set({ mode: "allow", sites: ["https://Docs.test/"] });
  assert.deepEqual(storage.data[SITES_KEY], { mode: "allow", sites: ["docs.test"] });
  const reloaded = createSitePolicy(storage);
  await reloaded.ready;
  assert.deepEqual(reloaded.get(), { mode: "allow", sites: ["docs.test"] });
});

const ORIGIN = "moz-extension://0b0f6d2e-1111-4111-8111-000000000001/";
const api = { runtime: { id: "addon@test", getURL: (p) => `${ORIGIN}${p}` } };
const page = { id: "addon@test", url: `${ORIGIN}${SITES_PAGE}`, frameId: 0 };

test("only the settings page, in its top frame, reads or changes the list", async () => {
  const policy = createSitePolicy(fakeStorage());
  const settings = createSiteSettings({ api, policy });
  for (const sender of [{ ...page, frameId: 3 }, { ...page, url: `${ORIGIN}panel/panel.html` }, { ...page, id: "other@test" }, { id: "addon@test", url: "https://evil.test/", tab: { id: 1 } }, undefined]) {
    assert.equal(await settings.handle({ type: "sites.add", site: "evil.test" }, sender), null);
  }
  assert.deepEqual(policy.get(), { mode: "block", sites: [] });
  assert.equal(await settings.handle({ type: "sites.other" }, page), null);
});

test("the settings page adds, refuses, removes and switches modes", async () => {
  const policy = createSitePolicy(fakeStorage());
  const settings = createSiteSettings({ api, policy });
  assert.deepEqual(await settings.handle({ type: "sites.add", site: "https://Bank.test/login" }, page), { policy: { mode: "block", sites: ["bank.test"] }, added: "bank.test" });
  assert.deepEqual(await settings.handle({ type: "sites.add", site: "bank.test" }, page), { policy: { mode: "block", sites: ["bank.test"] }, error: "bank.test is already listed." });
  assert.match((await settings.handle({ type: "sites.add", site: "ftp://x.test" }, page)).error, /Only web sites/);
  assert.deepEqual(await settings.handle({ type: "sites.mode", mode: "allow" }, page), { policy: { mode: "allow", sites: ["bank.test"] } });
  assert.deepEqual(await settings.handle({ type: "sites.mode", mode: "anything" }, page), { policy: { mode: "block", sites: ["bank.test"] } });
  assert.deepEqual(await settings.handle({ type: "sites.remove", site: "bank.test" }, page), { policy: { mode: "block", sites: [] } });
  assert.deepEqual(await settings.handle({ type: "sites.get" }, page), { policy: { mode: "block", sites: [] } });
});

// A browser with session tab 1 in window 10, a user tab 2 in window 20, and tab 3 opened as a popup window by tab 1.
function filterSetup({ sites = ["bank.test"], mode = "block" } = {}) {
  const tabs = new Map([[1, { id: 1, windowId: 10 }], [2, { id: 2, windowId: 20 }], [3, { id: 3, windowId: 30 }], [4, { id: 4, windowId: 20, openerTabId: 1 }]]);
  const frames = new Map();
  const api = {
    tabs: { get: async (id) => { if (!tabs.has(id)) throw new Error("no tab"); return tabs.get(id); }, onRemoved: { addListener() {} } },
    webNavigation: { getAllFrames: async ({ tabId }) => frames.get(tabId) ?? [{ frameId: 0, url: tabs.get(tabId)?.url }] },
    webRequest: { onBeforeRequest: { addListener() {} } },
  };
  const sessions = { sessionOfTab: async (tab) => (tab.windowId === 10 ? "s" : null) };
  const policy = createSitePolicy(fakeStorage({ [SITES_KEY]: { mode, sites } }));
  const owners = createOwners({ api, sessions });
  const filter = createSiteFilter({ api, policy, owners });
  const load = (tabId, url, type = "main_frame") => filter.onBeforeRequest({ tabId, url, type });
  return { filter, owners, policy, load, tabs, frames };
}

test("loads of a refused site are cancelled in the session's tabs only, and reported once", async () => {
  const { filter, load } = filterSetup();
  assert.deepEqual(await load(1, "https://www.bank.test/"), { cancel: true });
  assert.deepEqual(await load(1, "https://bank.test/frame", "sub_frame"), { cancel: true });
  assert.deepEqual(await load(1, "https://news.test/"), {});
  assert.deepEqual(await load(2, "https://bank.test/"), {});
  assert.deepEqual(await load(-1, "https://bank.test/"), {});
  assert.deepEqual(filter.take("s"), [
    "Tab 1: a page load was blocked before it was sent: bank.test is on your list of sites Claude may not use.",
    "Tab 1: a frame was blocked before it was sent: bank.test is on your list of sites Claude may not use.",
  ]);
  assert.deepEqual(filter.take("s"), []);
});

test("a tab or popup a session page opened is filtered before the session adopts it", async () => {
  const { owners, load } = filterSetup();
  // Tab 4 names its opener; the popup window's tab 3 doesn't, so the navigation-target event supplies it.
  assert.deepEqual(await load(4, "https://bank.test/"), { cancel: true });
  assert.deepEqual(await load(3, "https://bank.test/"), {});
  owners.opened(3, 1);
  assert.deepEqual(await load(3, "https://bank.test/"), { cancel: true });
});

test("with nothing to refuse the filter answers at once, and a load in a tab that can't be found goes through", async () => {
  const { filter, policy, load, tabs } = filterSetup({ sites: [] });
  await policy.ready;
  assert.deepEqual(load(1, "https://bank.test/"), {});
  await policy.set({ mode: "block", sites: ["bank.test"] });
  tabs.delete(1);
  assert.deepEqual(await load(1, "https://bank.test/"), {});
  assert.deepEqual(filter.take("s"), []);
});

test("the backstop checks the tab's address and every frame in it", async () => {
  const { filter, frames } = filterSetup();
  assert.equal(await filter.refusalFor({ id: 1, url: "https://bank.test/" }), "bank.test is on your list of sites Claude may not use");
  frames.set(1, [{ frameId: 0, url: "https://news.test/" }, { frameId: 5, url: "about:srcdoc" }, { frameId: 6, url: "https://pay.bank.test/widget" }]);
  assert.equal(await filter.refusalFor({ id: 1, url: "https://news.test/" }), "it holds a frame from a site Claude may not use (bank.test is on your list of sites Claude may not use)");
  frames.set(1, [{ frameId: 0, url: "https://news.test/" }, { frameId: 5, url: "about:blank" }]);
  assert.equal(await filter.refusalFor({ id: 1, url: "https://news.test/" }), null);
});
