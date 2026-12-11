import test from "node:test";
import assert from "node:assert/strict";
import { HOLD_MS, allowedOnWholePage, createChecks, providerOf } from "../../extension/background/checks.js";

// Addresses as recorded in Nightly on 2026-12-11 (.baseline/probe-checks2.txt), shortened.
const SEEN = {
  checkbox: "https://www.google.com/recaptcha/api2/anchor?ar=1&k=6Le-wvkSAAAAAPBMRTvw0Q4Muexq9bi0DJwx_mJ-&co=x&hl=en&v=i&size=normal&sa=action&cb=c",
  badge: "https://www.google.com/recaptcha/api2/anchor?ar=1&k=6LdKlZEpAAAAAAOQjzC2v_d36tWxCl6dWsozdSy9&co=x&hl=en&v=i&size=invisible&cb=k",
  challenge: "https://www.google.com/recaptcha/api2/bframe?hl=en&v=i&k=6Le-wvkSAAAAAPBMRTvw0Q4Muexq9bi0DJwx_mJ-&bft=0d",
  hcaptcha: "https://newassets.hcaptcha.com/captcha/v1/b6b44e85/static/hcaptcha.html#frame=checkbox&id=0uqm4fr7oklc&host=accounts.hcaptcha.com",
  hchallenge: "https://newassets.hcaptcha.com/captcha/v1/b6b44e85/static/hcaptcha.html#frame=challenge&id=0uqm4fr7oklc",
  turnstile: "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/f/av0/rch/bqr2a/1x00000000000000000000AA/light/fbE/new/normal?lang=auto",
};

test("frames are recognised from the recorded addresses, and the reCAPTCHA badge is not a check", () => {
  assert.equal(providerOf(SEEN.checkbox).name, "reCAPTCHA");
  assert.equal(providerOf(SEEN.challenge).name, "reCAPTCHA");
  assert.equal(providerOf(SEEN.badge), null);
  assert.equal(providerOf(SEEN.hcaptcha).name, "hCaptcha");
  assert.equal(providerOf(SEEN.hchallenge).name, "hCaptcha");
  assert.equal(providerOf(SEEN.turnstile).name, "Cloudflare Turnstile");
  // The test profile serves these over http.
  assert.equal(providerOf(SEEN.turnstile.replace("https:", "http:").replace(".com/", ".com:8080/")).name, "Cloudflare Turnstile");
  for (const other of ["https://www.google.com/recaptcha/api.js", "https://www.google.com/search?q=recaptcha", "https://evil.test/recaptcha/api2/anchor", "https://www.google.com.evil.test/recaptcha/api2/anchor",
    "https://hcaptcha.com.evil.test/hcaptcha.html", "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page", "about:blank", "not a url", "data:text/html,x", "ftp://www.google.com/recaptcha/api2/anchor"]) {
    assert.equal(providerOf(other), null, other);
  }
});

test("a whole-page check leaves Claude only reading, waiting and leaving", () => {
  for (const tool of ["read_page", "get_page_text", "find", "read_console_messages", "read_network_requests", "navigate", "tabs_close"]) assert.equal(allowedOnWholePage(tool, {}), true, tool);
  for (const action of ["screenshot", "zoom", "wait"]) assert.equal(allowedOnWholePage("computer", { action }), true, action);
  for (const action of ["left_click", "right_click", "double_click", "triple_click", "type", "key", "scroll", "scroll_to", "hover", "left_click_drag", "something_new", undefined]) {
    assert.equal(allowedOnWholePage("computer", { action }), false, String(action));
  }
  for (const tool of ["form_input", "file_upload", "resize_window", "something_new"]) assert.equal(allowedOnWholePage(tool, {}), false, tool);
});

function setup({ frames = [], inspect = () => ({ shown: [], answered: [] }), clock = { t: 1000 } } = {}) {
  const asked = [];
  const pills = [];
  const inspected = [];
  const api = {
    webNavigation: { getAllFrames: async () => frames },
    windows: { update: async (windowId, props) => asked.push([windowId, props]) },
  };
  const content = {
    call: async (tabId, frameId, op, args) => {
      if (op === "indicator.check") pills.push(args.on);
      if (op === "checks.inspect") {
        inspected.push([frameId, args]);
        return inspect(frameId, args);
      }
      return {};
    },
  };
  const checks = createChecks({ api, content, now: () => clock.t });
  return { checks, asked, pills, inspected, clock };
}
const PAGE = "https://site.test/account";
const TAB = { id: 4, windowId: 9, url: PAGE };
const cloudflare = (tabId, value = "challenge", url = PAGE) => ({ tabId, type: "main_frame", url, responseHeaders: [{ name: "Cf-Mitigated", value }] });
const commit = (frameId = 0, url = PAGE) => ({ tabId: 4, frameId, url });

test("Cloudflare's header marks the page it came with while the tab shows that address, whatever order the events come in", async () => {
  const { checks } = setup();
  const before = { ...TAB, url: "https://site.test/" };
  checks.onHeadersReceived(cloudflare(4));
  // Before the commit, the tab still shows the page before.
  assert.equal((await checks.find(before)).whole, null);
  assert.equal((await checks.find(TAB)).whole, "Cloudflare");
  // Commits, a frame's or a late about:blank, change nothing, before or after the headers.
  checks.onCommitted(commit());
  checks.onCommitted(commit(3, "https://challenges.cloudflare.com/x"));
  checks.onCommitted(commit(0, "about:blank"));
  assert.equal((await checks.find(TAB)).whole, "Cloudflare");
  assert.equal((await checks.find({ ...TAB, url: `${PAGE}#top` })).whole, "Cloudflare");
  // The page changing its own address keeps the mark.
  checks.onSameDocument({ tabId: 4, frameId: 0, url: `${PAGE}?__cf_chl_rt_tk=x` });
  assert.equal((await checks.find({ ...TAB, url: `${PAGE}?__cf_chl_rt_tk=x` })).whole, "Cloudflare");
  checks.onSameDocument({ tabId: 4, frameId: 0, url: PAGE });
  // Another page from the cache (no response seen) isn't marked.
  assert.equal((await checks.find(before)).whole, null);
  // The next top-level response without the header clears it.
  checks.onHeadersReceived({ tabId: 4, type: "main_frame", url: PAGE, responseHeaders: [{ name: "Server", value: "cloudflare" }] });
  assert.equal((await checks.find(TAB)).whole, null);
  // Other values, other tabs and frames' responses don't count; a closed tab is forgotten.
  checks.onHeadersReceived(cloudflare(4, "block"));
  checks.onHeadersReceived(cloudflare(-1));
  checks.onHeadersReceived({ ...cloudflare(4), type: "sub_frame" });
  assert.equal((await checks.find(TAB)).whole, null);
  checks.onHeadersReceived(cloudflare(4));
  checks.onRemoved(4);
  assert.equal((await checks.find(TAB)).whole, null);
});

test("a provider's frame is a check only when its page shows it and its answer isn't in yet; frames inside it go with it", async () => {
  const frames = [
    { frameId: 0, parentFrameId: -1, url: "https://shop.test/" },
    { frameId: 2, parentFrameId: 0, url: SEEN.checkbox },
    { frameId: 3, parentFrameId: 2, url: "about:blank" },
    { frameId: 4, parentFrameId: 0, url: SEEN.challenge },
    { frameId: 5, parentFrameId: 0, url: SEEN.badge },
    { frameId: 6, parentFrameId: 0, url: "https://ads.test/" },
  ];
  let state = { shown: [2], answered: [] };
  const { checks, inspected } = setup({ frames, inspect: () => state });
  let found = await checks.find(TAB);
  assert.deepEqual([...found.blocked], [[2, "reCAPTCHA"], [3, "reCAPTCHA"]]);
  assert.deepEqual(found.names, ["reCAPTCHA"]);
  // Only the provider frames are asked about, in the page that holds them, with the provider's answer field.
  assert.deepEqual(inspected, [[0, { frameIds: [2, 4], fields: ["g-recaptcha-response"] }]]);
  state = { shown: [2, 4], answered: ["g-recaptcha-response"] };
  found = await checks.find(TAB);
  assert.equal(found.any, false);
  assert.equal(found.blocked.size, 0);
  // Nothing from a provider: the page isn't asked at all.
  const plain = setup({ frames: [frames[0], frames[4], frames[5]] });
  assert.equal((await plain.checks.find(TAB)).any, false);
  assert.equal(plain.inspected.length, 0);
  // A page that can't be asked hides nothing from Claude: the frame doesn't count.
  const silent = setup({ frames, inspect: () => { throw new Error("no script"); } });
  assert.equal((await silent.checks.find(TAB)).any, false);
});

test("the user is told after the check has stayed a moment, asked once per page load, and the pill clears with the check", async () => {
  const frames = [{ frameId: 0, parentFrameId: -1, url: "https://shop.test/" }, { frameId: 2, parentFrameId: 0, url: SEEN.turnstile }];
  let shown = [2];
  const { checks, asked, pills, clock } = setup({ frames, inspect: () => ({ shown, answered: [] }) });
  await checks.notice(TAB, await checks.find(TAB));
  assert.deepEqual([asked, pills], [[], []]);
  clock.t += HOLD_MS;
  await checks.notice(TAB, await checks.find(TAB));
  clock.t += 5000;
  await checks.notice(TAB, await checks.find(TAB));
  assert.deepEqual(asked, [[9, { drawAttention: true }]]);
  assert.deepEqual(pills, [true]);
  shown = [];
  await checks.notice(TAB, await checks.find(TAB));
  assert.deepEqual(pills, [true, false]);
  // Back on the same page load: the pill comes back after the hold, but the window isn't asked again.
  shown = [2];
  await checks.notice(TAB, await checks.find(TAB));
  clock.t += HOLD_MS;
  await checks.notice(TAB, await checks.find(TAB));
  assert.deepEqual(pills, [true, false, true]);
  assert.equal(asked.length, 1);
  // A new page load asks again.
  checks.onCommitted(commit());
  await checks.notice(TAB, await checks.find(TAB));
  clock.t += HOLD_MS;
  await checks.notice(TAB, await checks.find(TAB));
  assert.equal(asked.length, 2);
});
