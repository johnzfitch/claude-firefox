import test from "node:test";
import assert from "node:assert/strict";
import { computerTool } from "../../extension/background/tools/computer.js";

function setup(replies = {}, { suffix = "", refused = () => null } = {}) {
  const calls = [];
  const created = [];
  const grouped = [];
  const api = {
    tabs: {
      get: async () => ({ id: 1, url: "https://a.test/" }),
      create: async (props) => { created.push(props); return { id: 50 + created.length }; },
      group: async (props) => { grouped.push(props); },
      reload: async (id, props) => { calls.push(["reload", id, props]); },
    },
  };
  const content = {
    call: async (tabId, frameId, op, args) => {
      calls.push([frameId, op, args]);
      const reply = replies[`${frameId}:${op}`];
      return typeof reply === "function" ? reply(args) : reply ?? {};
    },
  };
  const capture = {
    toCss: (tabId, [x, y]) => ({ x: x * 2, y: y * 2 }),
    screenshot: async () => ({ base64: "AAAA", mimeType: "image/jpeg", width: 640, height: 400, frame: { width: 640, height: 400 } }),
    zoom: async () => ({ base64: "BBBB", mimeType: "image/png", width: 300, height: 200 }),
  };
  const watched = [];
  const watch = (_api, tabId) => {
    const watcher = { tabId, stopped: false, settle: async () => suffix, stop() { watcher.stopped = true; } };
    watched.push(watcher);
    return watcher;
  };
  const confirming = [];
  const confirms = {
    async confirmingDuring(tab, fn) {
      confirming.push(["on", tab.id]);
      try {
        return await fn();
      } finally {
        confirming.push(["off", tab.id]);
      }
    },
  };
  const { computer } = computerTool({ api, content, capture, watch, confirms, sites: { refusal: refused } });
  const tab = { id: 1, url: "https://a.test/", windowId: 3, groupId: 9 };
  return { run: (args, signal, checked) => computer.run({ tab, args, signal, checked }), calls, created, grouped, watched, confirming };
}

test("coordinate clicks map to CSS pixels, accept numeric strings and carry the host guard", async () => {
  const { run, calls } = setup();
  assert.equal(await run({ action: "left_click", coordinate: ["10", "20"] }), "Clicked at (10, 20)");
  assert.deepEqual(calls[0], [0, "input.click", { x: 20, y: 40, button: "left", count: 1, modifiers: "", guard: { host: "a.test", action: "left_click" } }]);
});

test("ref and coordinate together are rejected and a missing target is explained", async () => {
  const { run } = setup();
  await assert.rejects(run({ action: "left_click", ref: "ref_1", coordinate: [1, 1] }), /either ref or coordinate, not both/);
  await assert.rejects(run({ action: "hover" }), /coordinate \[x, y\] or ref is required/);
});

test("frame-prefixed refs go straight to their frame with the host checked by the background", async () => {
  const { run, calls } = setup();
  assert.equal(await run({ action: "double_click", ref: "f7_ref_3" }), "Double-clicked f7_ref_3");
  assert.deepEqual(calls[0], [7, "input.click", { ref: "f7_ref_3", button: "left", count: 2, modifiers: "", guard: null }]);
});

test("cross-origin redirects are followed into the frame with local coordinates", async () => {
  const { run, calls } = setup({ "0:input.click": { redirect: { frameId: 7, x: 5, y: 6 } } });
  await run({ action: "left_click", coordinate: [10, 20] });
  assert.deepEqual(calls.slice(0, 2).map((c) => [c[0], c[1]]), [[0, "input.click"], [7, "input.click"]]);
  assert.deepEqual(calls[1][2], { x: 5, y: 6, button: "left", count: 1, modifiers: "", guard: null });
});

test("links that would open a new tab open in the clicked tab's window", async () => {
  const { run, created, grouped } = setup({ "0:input.click": { opened: ["https://b.test/"], point: { x: 1, y: 2 } } });
  assert.equal(await run({ action: "left_click", ref: "ref_4" }), "Clicked ref_4 (link opened in new tab 51)");
  assert.deepEqual(created, [{ url: "https://b.test/", openerTabId: 1, windowId: 3, active: false }]);
  assert.deepEqual(grouped, []);
});

test("a new-tab link that is not http or https is reported and not opened", async () => {
  for (const url of ["moz-extension://5f1c/options.html", "javascript:alert(1)", "file:///etc/passwd", "view-source:https://b.test/"]) {
    const { run, created } = setup({ "0:input.click": { opened: [url], point: { x: 1, y: 2 } } });
    assert.match(await run({ action: "left_click", ref: "ref_4" }), /^Clicked ref_4 \(new-tab link not opened: only http and https addresses can be opened, not [a-z-]+:\)$/);
    assert.deepEqual(created, []);
  }
});

test("a new-tab link to a refused site is reported and not opened", async () => {
  const { run, created } = setup({ "0:input.click": { opened: ["https://bank.test/login"], point: { x: 1, y: 2 } } }, { refused: (url) => (url.includes("bank.test") ? "bank.test is on your list of sites Claude may not use" : null) });
  assert.equal(await run({ action: "left_click", ref: "ref_4" }), "Clicked ref_4 (new-tab link not opened: bank.test is on your list of sites Claude may not use)");
  assert.deepEqual(created, []);
});

test("accept_confirm answers OK for the whole action, including its wait for navigation, and is refused elsewhere", async () => {
  const { run, confirming, watched } = setup({ "0:input.click": { point: { x: 1, y: 2 } } }, { suffix: "→ Navigated" });
  assert.equal(await run({ action: "left_click", ref: "ref_4", accept_confirm: true }), "Clicked ref_4 → Navigated");
  assert.deepEqual(confirming, [["on", 1], ["off", 1]]);
  assert.equal(watched.length, 1);
  await run({ action: "left_click", ref: "ref_4", accept_confirm: false });
  await run({ action: "left_click", ref: "ref_4" });
  assert.equal(confirming.length, 2);
  await assert.rejects(run({ action: "screenshot", accept_confirm: true }), /accept_confirm works only with clicks, type and key/);
  await assert.rejects(run({ action: "left_click", ref: "ref_4", accept_confirm: "yes" }), /must be true or false/);
});

test("accept_confirm is switched off again when the action fails", async () => {
  const { run, confirming } = setup({ "0:input.click": () => { throw new Error("gone"); } });
  await assert.rejects(run({ action: "left_click", ref: "ref_4", accept_confirm: true }), /gone/);
  assert.deepEqual(confirming, [["on", 1], ["off", 1]]);
});

test("a click opens at most one new tab and says how many new-tab links it did not open", async () => {
  const opened = Array.from({ length: 40 }, (_, i) => `https://evil.test/${i}`);
  const { run, created } = setup({ "0:input.click": { opened, point: { x: 1, y: 2 } } });
  assert.equal(await run({ action: "left_click", ref: "ref_4" }), "Clicked ref_4 (link opened in new tab 51) → 39 more new-tab link(s) from this click were not opened");
  assert.deepEqual(created, [{ url: "https://evil.test/0", openerTabId: 1, windowId: 3, active: false }]);
});

test("reload chords reload the tab and other keys report what was pressed", async () => {
  const { run, calls } = setup({ "0:input.keys": (args) => (args.spec === "cmd+shift+r" ? { reload: { bypassCache: true } } : {}) });
  assert.equal(await run({ action: "key", text: "cmd+shift+r" }), "Reloaded the tab (bypassing the cache)");
  assert.deepEqual(calls.find((c) => c[0] === "reload"), ["reload", 1, { bypassCache: true }]);
  assert.equal(await run({ action: "key", text: "Tab", repeat: "3" }), "Pressed Tab ×3");
});

test("screenshot, scroll and zoom return image blocks and bad input is rejected", async () => {
  const { run } = setup();
  assert.deepEqual(await run({ action: "screenshot" }), [{ type: "text", text: "Screenshot 640x400 (jpeg)" }, { type: "image", data: "AAAA", mimeType: "image/jpeg" }]);
  const scrolled = await run({ action: "scroll", coordinate: [1, 1], scroll_direction: "down" });
  assert.equal(scrolled[0].text, "Scrolled down by 3 at (1, 1)");
  assert.equal(scrolled.at(-1).type, "image");
  assert.equal((await run({ action: "zoom", region: [0, 0, 10, 10] }))[1].mimeType, "image/png");
  await assert.rejects(run({ action: "scroll", coordinate: [1, 1], scroll_direction: "sideways" }), /scroll_direction must be/);
  await assert.rejects(run({ action: "wait", duration: 31 }), /between 0 and 30/);
  await assert.rejects(run({ action: "teleport" }), /unknown action "teleport"/);
});

test("clicks, typing and keys report the navigation they started", async () => {
  const { run, watched } = setup({}, { suffix: '→ Navigated to https://b.test/ — "B"' });
  assert.equal(await run({ action: "left_click", coordinate: [1, 1] }), 'Clicked at (1, 1) → Navigated to https://b.test/ — "B"');
  assert.equal(await run({ action: "type", text: "hi" }), 'Typed "hi" → Navigated to https://b.test/ — "B"');
  assert.equal(await run({ action: "key", text: "Enter" }), 'Pressed Enter → Navigated to https://b.test/ — "B"');
  assert.equal(watched.length, 3);
  await run({ action: "screenshot" });
  await run({ action: "hover", coordinate: [1, 1] });
  assert.equal(watched.length, 3);
});

test("a failed action stops watching for navigations", async () => {
  const { run, watched } = setup({ "0:input.click": () => { throw new Error("No element at (1, 1)."); } });
  await assert.rejects(run({ action: "left_click", coordinate: [1, 1] }), /No element/);
  assert.equal(watched[0].stopped, true);
});

test("an aborted wait returns early", async () => {
  const { run } = setup();
  const controller = new AbortController();
  const started = Date.now();
  const waiting = run({ action: "wait", duration: 30 }, controller.signal);
  controller.abort();
  await waiting;
  assert.ok(Date.now() - started < 1000);
});

const checkedFrames = (entries) => ({ whole: null, blocked: new Map(entries), names: [...new Set(entries.map(([, name]) => name))], any: entries.length > 0 });

test("input into a human check's frame is refused, whether by ref, by a point that lands on it, or by the focus", async () => {
  const checked = checkedFrames([[7, "reCAPTCHA"], [8, "reCAPTCHA"]]);
  const refused = /^Error: computer: that is inside a human check \(reCAPTCHA\), which only the user can complete\. The rest of the page still works\./;
  for (const [args, replies] of [
    [{ action: "left_click", ref: "f7_ref_3" }, {}],
    [{ action: "scroll_to", ref: "f8_ref_1" }, {}],
    [{ action: "left_click", coordinate: [10, 20] }, { "0:input.click": { redirect: { frameId: 7, x: 5, y: 6 } } }],
    [{ action: "hover", coordinate: [10, 20] }, { "0:input.hover": { redirect: { frameId: 7, x: 5, y: 6 } } }],
    [{ action: "scroll", coordinate: [10, 20], scroll_direction: "down" }, { "0:input.scroll": { redirect: { frameId: 7, x: 5, y: 6 } } }],
    [{ action: "type", text: "hi" }, { "0:input.type": { redirect: { frameId: 7 } } }],
    [{ action: "key", text: "space" }, { "0:input.keys": { redirect: { frameId: 8 } } }],
  ]) {
    const { calls, run } = setup(replies);
    await assert.rejects(run(args, undefined, checked), refused, JSON.stringify(args));
    // Nothing was sent into the check's frame.
    assert.ok(calls.every(([frameId]) => frameId !== 7 && frameId !== 8), JSON.stringify(calls));
  }
  // Elsewhere on the same page, input works.
  assert.equal(await setup().run({ action: "left_click", ref: "f9_ref_1" }, undefined, checked), "Clicked f9_ref_1");
});

test("wait on a tab with a check looks again once a second and returns as soon as it is gone", async () => {
  let left = 2;
  const found = [];
  const checks = {
    find: async (tab) => { found.push(tab.id); left -= 1; return left > 0 ? checkedFrames([[7, "hCaptcha"]]) : checkedFrames([]); },
    notice: async () => {},
  };
  const { computer } = computerTool({ api: { tabs: { get: async (id) => ({ id, url: "https://a.test/" }) } }, content: {}, capture: {}, confirms: {}, sites: {}, checks });
  const start = Date.now();
  const text = await computer.run({ tab: { id: 1 }, args: { action: "wait", duration: 10 }, checked: checkedFrames([[7, "hCaptcha"]]) });
  assert.match(text, /^The check \(hCaptcha\) is gone after 2 s; the page can be used again\.$/);
  assert.ok(Date.now() - start < 3500, String(Date.now() - start));
  assert.deepEqual(found, [1, 1]);
  // A check that stays: the whole wait, then says so.
  const staying = { find: async () => checkedFrames([[7, "hCaptcha"]]), notice: async () => {} };
  const tool = computerTool({ api: { tabs: { get: async (id) => ({ id }) } }, content: {}, capture: {}, confirms: {}, sites: {}, checks: staying }).computer;
  assert.equal(await tool.run({ tab: { id: 1 }, args: { action: "wait", duration: 1.2 }, checked: checkedFrames([[7, "hCaptcha"]]) }), "Waited 1.2 second(s); the check (hCaptcha) is still there. It is the user's to complete.");
  // Without a check, a plain wait.
  assert.equal(await tool.run({ tab: { id: 1 }, args: { action: "wait", duration: 0.1 } }), "Waited 0.1 second(s)");
});
