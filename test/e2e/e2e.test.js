import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { APPROVAL_PAGE, DENIED_MESSAGE, WAITING_MESSAGE } from "../../extension/background/approval.js";
import { STOPPED_MESSAGE } from "../../extension/background/control.js";
import { PANEL_PAGE } from "../../extension/background/panel.js";
import { REFUSED_TITLE, SITES_PAGE } from "../../extension/background/sites.js";
import { TOOLS } from "../../host/src/tools.js";
import { imagesOf, startHarness, textOf } from "./harness.js";
import { BIG_ID } from "./fixtures.js";

let h;
before(async () => { h = await startHarness(); }, { timeout: 180_000 });
after(async () => { await h?.close(); }, { timeout: 60_000 });

async function openTab(path, origin = h.fixtures.a) {
  const created = textOf(await h.call("tabs_create"));
  const tabId = Number(/Created tab (\d+)/.exec(created)[1]);
  const nav = await h.call("navigate", { tabId, url: `${origin}${path}` });
  assert.equal(nav.isError, false, textOf(nav));
  return tabId;
}

async function eventually(check, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await check();
    } catch (err) {
      if (Date.now() > end) throw err;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

describe("tabs and navigation", () => {
  test("tabs_context asks for createIfEmpty before a window exists", async () => {
    assert.match(textOf(await h.call("tabs_context")), /createIfEmpty: true/);
  });

  test("tabs_context with createIfEmpty opens a window holding one tab", async () => {
    const ctx = JSON.parse(textOf(await h.call("tabs_context", { createIfEmpty: true })));
    assert.equal(ctx.availableTabs.length, 1);
    assert.ok(Number.isInteger(ctx.windowId));
  });

  test("navigate waits for the load and reports URL and title", async () => {
    const tabId = await openTab("/basic.html");
    const r = await h.call("navigate", { tabId, url: `${h.fixtures.a}/basic.html?again` });
    assert.match(textOf(r), /^Navigated to http:\/\/127\.0\.0\.1:\d+\/basic\.html\?again — "Basic page"$/);
  });

  test("navigate back returns to the previous page", async () => {
    const tabId = await openTab("/basic.html?first");
    await h.call("navigate", { tabId, url: `${h.fixtures.a}/basic.html?second` });
    assert.match(textOf(await h.call("navigate", { tabId, url: "back" })), /basic\.html\?first/);
  });

  test("another session cannot touch this session's tabs", async () => {
    const tabId = await openTab("/basic.html");
    const other = await h.connect();
    const noWindow = await other.call("navigate", { tabId, url: "about:blank" });
    assert.equal(noWindow.isError, true);
    assert.match(textOf(noWindow), /no window yet/);
    await other.call("tabs_context", { createIfEmpty: true });
    const denied = await other.call("navigate", { tabId, url: "about:blank" });
    assert.equal(denied.isError, true);
    assert.match(textOf(denied), new RegExp(`Tab ${tabId} is not in this session's window`));
    await other.close();
  });

  test("closed tabs leave the window and can no longer be used", async () => {
    const tabId = await openTab("/basic.html");
    await h.call("tabs_close", { tabId });
    const ctx = JSON.parse(textOf(await h.call("tabs_context")));
    assert.ok(!ctx.availableTabs.some((t) => t.tabId === tabId));
    const r = await h.call("navigate", { tabId, url: "about:blank" });
    assert.equal(r.isError, true);
    assert.match(textOf(r), /Valid tab IDs: \d+/);
  });

  test("navigate refuses addresses that are not http or https, including the add-on's own pages", async () => {
    const tabId = await openTab("/basic.html");
    for (const [url, scheme] of [["moz-extension://00000000-0000-0000-0000-000000000000/manifest.json", "moz-extension:"], ["view-source:https://example.com/", "view-source:"], ["file:///C:/Windows/win.ini", "file:"]]) {
      const r = await h.call("navigate", { tabId, url });
      assert.equal(r.isError, true, url);
      assert.equal(textOf(r), `navigate: only http and https addresses can be opened, not ${scheme}`);
    }
    assert.match(textOf(await h.call("get_page_text", { tabId })), /Basic/);
  });

  test("links to non-web addresses don't open, whether they target a new tab or the same tab", async () => {
    const tabId = await openTab("/links.html");
    const linkRef = async (name) => new RegExp(`link "${name}" \\[(ref_\\d+)\\]`).exec(textOf(await h.call("read_page", { tabId })))[1];
    const tabCount = async () => JSON.parse(textOf(await h.call("tabs_context"))).availableTabs.length;
    const urlOf = async () => JSON.parse(textOf(await h.call("tabs_context"))).availableTabs.find((t) => t.tabId === tabId).url;
    const before = await tabCount();
    // The add-on opens new-tab links itself, so it checks them.
    const r = await h.call("computer", { action: "left_click", tabId, ref: await linkRef("New tab view-source") });
    assert.match(textOf(r), /^Clicked ref_\d+ \(new-tab link not opened: only http and https addresses can be opened, not view-source:\)/);
    assert.equal(await tabCount(), before);
    // Same-tab links are followed by Firefox, which refuses these from page content.
    for (const name of ["Same tab view-source", "Same tab file", "Same tab about config"]) {
      await h.call("computer", { action: "left_click", tabId, ref: await linkRef(name) });
      await new Promise((resolve) => setTimeout(resolve, 1000));
      assert.match(await urlOf(), /\/links\.html$/, name);
    }
    // Control: an ordinary link clicked the same way is followed.
    await h.call("computer", { action: "left_click", tabId, ref: await linkRef("Same tab basic") });
    await eventually(async () => assert.match(await urlOf(), /\/basic\.html$/));
  });

  test("resize_window resizes the tab's window", async () => {
    const tabId = await openTab("/basic.html");
    assert.equal(textOf(await h.call("resize_window", { tabId, width: 1280, height: 900 })), "Resized window to 1280x900");
  });
});

describe("reading pages", () => {
  test("read_page shows landmarks, refs, options, shadow DOM and redacted secrets", async () => {
    const tabId = await openTab("/tree.html");
    const text = textOf(await h.call("read_page", { tabId }));
    assert.match(text, /link "Home" \[ref_\d+\] href="http:\/\/127\.0\.0\.1:\d+\/basic\.html"/);
    assert.match(text, /textbox "Email" \[ref_\d+\] type="email" placeholder="you@example.com"/);
    assert.match(text, /option "United States" \(selected\) value="us"/);
    assert.match(text, /textbox "Password" \[ref_\d+\] type="password" value="\(sensitive value hidden\)"/);
    assert.doesNotMatch(text, /hunter2/);
    assert.match(text, /button "Shadow action" \[ref_\d+\]/);
    assert.match(text, /\n\nViewport: \d+x\d+$/);
  });

  test("read_page shows expanded, selected and pressed states", async () => {
    const tabId = await openTab("/tree.html");
    const text = textOf(await h.call("read_page", { tabId }));
    assert.match(text, /button "Menu" \[ref_\d+\] \(collapsed\)/);
    assert.match(text, /tab "Overview" \[ref_\d+\] \(selected\)/);
    assert.match(text, /button "Bold" \[ref_\d+\] \(pressed\)/);
    assert.match(text, /button "More options" \[ref_\d+\] \(collapsed\)/);
  });

  test("refs are stable between calls", async () => {
    const tabId = await openTab("/tree.html");
    const ref = (text) => /button "Subscribe" \[(ref_\d+)\]/.exec(text)[1];
    const first = ref(textOf(await h.call("read_page", { tabId })));
    const second = ref(textOf(await h.call("read_page", { tabId, filter: "interactive" })));
    assert.equal(first, second);
  });

  test("the interactive filter drops off-screen and non-interactive elements", async () => {
    const tabId = await openTab("/tree.html");
    const text = textOf(await h.call("read_page", { tabId, filter: "interactive" }));
    assert.match(text, /Subscribe/);
    assert.doesNotMatch(text, /Far below|Welcome/);
  });

  test("ref_id focuses on one subtree and max_chars truncates", async () => {
    const tabId = await openTab("/tree.html");
    const full = textOf(await h.call("read_page", { tabId }));
    const navRef = /navigation \[(ref_\d+)\]/.exec(full)[1];
    const nav = textOf(await h.call("read_page", { tabId, ref_id: navRef }));
    assert.match(nav, /About us/);
    assert.doesNotMatch(nav, /Subscribe/);
    assert.match(textOf(await h.call("read_page", { tabId, max_chars: 200 })), /\[output truncated at \d+ of \d+ characters/);
  });

  test("same-origin and cross-origin iframe contents are included", async () => {
    const tabId = await openTab(`/frames.html?b=${encodeURIComponent(h.fixtures.b)}`);
    const text = textOf(await h.call("read_page", { tabId }));
    assert.match(text, /button "Same-origin button" \[ref_\d+\]/);
    assert.match(text, /iframe "Cross-origin frame" \[ref_\d+\] \[frame \d+\]/);
    assert.match(text, /button "Frame button" \[f\d+_ref_\d+\]/);
  });

  test("find ranks the best keyword match first", async () => {
    const tabId = await openTab("/tree.html");
    const text = textOf(await h.call("find", { tabId, query: "subscribe button" }));
    assert.match(text, /^Found \d+ element\(s\) matching "subscribe button", best first:\n\n- ref_\d+: button "Subscribe"/);
  });
});

describe("forms and page text", () => {
  const refFor = (tree, role, name) => new RegExp(`${role} "${name}" \\[(ref_\\d+)\\]`).exec(tree)[1];
  let tabId;
  let tree;
  const log = async () => textOf(await h.call("get_page_text", { tabId }));

  before(async () => {
    tabId = await openTab("/forms.html");
    tree = textOf(await h.call("read_page", { tabId }));
  });

  test("form_input updates a React-style controlled input", async () => {
    assert.equal(textOf(await h.call("form_input", { tabId, ref: refFor(tree, "textbox", "Name"), value: "Ada" })), 'Set text value to "Ada" (previous: "old")');
    assert.match(await log(), /name changed to Ada/);
  });

  test("form_input handles select, checkbox, radio, number, date, textarea and contenteditable", async () => {
    const set = (role, name, value) => h.call("form_input", { tabId, ref: refFor(tree, role, name), value });
    await set("combobox", "Country", "Korea");
    await set("checkbox", "I agree", true);
    await set("radio", "Large", true);
    await set("spinbutton", "Quantity", 4);
    await set("textbox", "Date", "2026-10-17");
    await set("textbox", "Bio", "Hello");
    await set("generic", "Notes", "Final notes");
    const text = await log();
    for (const line of ["country change kr", "agree change true", "size l", "qty change 4", "when change 2026-10-17", "bio change Hello", "notes input"]) assert.match(text, new RegExp(line));
  });

  test("form_input never echoes password values", async () => {
    assert.equal(textOf(await h.call("form_input", { tabId, ref: refFor(tree, "textbox", "Secret"), value: "s3cret" })), "Set password value to (hidden) (previous: (hidden))");
  });

  test("form_input on a wrapper sets the control inside it", async () => {
    const r = textOf(await h.call("form_input", { tabId, ref: refFor(tree, "group", "Nickname field"), value: "Ada" }));
    assert.match(r, /\(used the <input> inside ref_\d+\)$/);
    assert.match(await log(), /nickname Ada/);
  });

  test("get_page_text prefers the article element", async () => {
    const articleTab = await openTab("/article.html");
    const text = textOf(await h.call("get_page_text", { tabId: articleTab }));
    assert.match(text, /^Title: Article page\nURL: http:\/\/127\.0\.0\.1:\d+\/article\.html\nSource element: <article>\n---\nHeadline/);
    assert.doesNotMatch(text, /Site navigation|Copyright footer/);
  });
});

describe("computer", () => {
  let tabId;
  let toShot;
  const computer = (args) => h.call("computer", { tabId, ...args });
  const log = async () => textOf(await h.call("get_page_text", { tabId }));
  async function frameMapper(id) {
    const [, w, hgt] = /Screenshot (\d+)x(\d+)/.exec(textOf(await h.call("computer", { tabId: id, action: "screenshot" }))).map(Number);
    const tree = textOf(await h.call("read_page", { tabId: id, filter: "interactive" }));
    // Notes such as "Tabs changed" can follow the viewport line.
    const viewport = /^Viewport: (\d+)x(\d+)$/m.exec(tree);
    assert.ok(viewport, tree);
    const [, vw, vh] = viewport.map(Number);
    return (x, y) => [Math.round((x * w) / vw), Math.round((y * hgt) / vh)];
  }

  before(async () => {
    tabId = await openTab("/input.html");
    toShot = await frameMapper(tabId);
  });

  test("screenshot returns a JPEG image block", async () => {
    const result = await computer({ action: "screenshot" });
    assert.match(textOf(result), /^Screenshot \d+x\d+ \(jpeg\)$/);
    assert.equal(imagesOf(result)[0].mimeType, "image/jpeg");
    assert.ok(imagesOf(result)[0].data.length > 1000);
  });

  test("coordinate clicks, double clicks and right clicks reach the element", async () => {
    await computer({ action: "left_click", coordinate: toShot(140, 70) });
    await computer({ action: "double_click", coordinate: toShot(140, 70) });
    await computer({ action: "right_click", coordinate: toShot(140, 70) });
    const text = await log();
    assert.match(text, /clicked big/);
    assert.match(text, /dblclicked big/);
    assert.match(text, /context big/);
  });

  test("hover dispatches mouseover", async () => {
    await computer({ action: "hover", coordinate: toShot(320, 55) });
    assert.match(await log(), /hovered/);
  });

  test("click by ref, typing Unicode and Enter submit the form", async () => {
    const query = /textbox "Query" \[(ref_\d+)\]/.exec(textOf(await h.call("read_page", { tabId })))[1];
    assert.equal(textOf(await computer({ action: "left_click", ref: query })), `Clicked ${query}`);
    await computer({ action: "type", text: "héllo 👋" });
    await computer({ action: "key", text: "Enter" });
    assert.match(await log(), /submitted héllo 👋/);
  });

  test("cmd+a then Backspace clears the field and Tab moves focus on", async () => {
    await computer({ action: "key", text: "cmd+a BackSpace" });
    assert.doesNotMatch(textOf(await h.call("read_page", { tabId })), /textbox "Query" \[ref_\d+\] value=/);
    await computer({ action: "key", text: "Tab" });
    const typed = await computer({ action: "type", text: "x" });
    assert.equal(typed.isError, true);
    assert.match(textOf(typed), /focus is on <button>/);
  });

  test("scroll scrolls the element under the pointer and returns a screenshot", async () => {
    const result = await computer({ action: "scroll", coordinate: toShot(140, 180), scroll_direction: "down", scroll_amount: 2 });
    assert.equal(imagesOf(result).length, 1);
    const report = /button "Report scroll" \[(ref_\d+)\]/.exec(textOf(await h.call("read_page", { tabId })))[1];
    await computer({ action: "left_click", ref: report });
    assert.match(await log(), /scrollTop 200/);
  });

  test("left_click_drag performs HTML5 drag and drop", async () => {
    await computer({ action: "left_click_drag", start_coordinate: toShot(450, 60), coordinate: toShot(500, 160) });
    assert.match(await log(), /dropped payload/);
  });

  test("target=_blank links open in a new tab inside the session's window", async () => {
    const link = /link "Open basic in new tab" \[(ref_\d+)\]/.exec(textOf(await h.call("read_page", { tabId })))[1];
    const opened = Number(/link opened in new tab (\d+)/.exec(textOf(await computer({ action: "left_click", ref: link })))[1]);
    const ctx = JSON.parse(textOf(await h.call("tabs_context")));
    assert.ok(ctx.availableTabs.some((t) => t.tabId === opened));
  });

  test("zoom returns a PNG and wait pauses", async () => {
    const zoomed = await computer({ action: "zoom", region: [...toShot(40, 40), ...toShot(240, 100)] });
    assert.equal(imagesOf(zoomed)[0].mimeType, "image/png");
    assert.match(textOf(await computer({ action: "wait", duration: 0.5 })), /^Waited 0\.5 second/);
  });

  test("clicks reach cross-origin iframes by ref and by coordinate", async () => {
    const frames = `/frames.html?b=${encodeURIComponent(h.fixtures.b)}`;
    const byRef = await openTab(frames);
    const ref = /button "Frame button" \[(f\d+_ref_\d+)\]/.exec(textOf(await h.call("read_page", { tabId: byRef })))[1];
    await h.call("computer", { tabId: byRef, action: "left_click", ref });
    assert.match(textOf(await h.call("read_page", { tabId: byRef })), /frame clicked/);

    const byPoint = await openTab(frames);
    const map = await frameMapper(byPoint);
    await h.call("computer", { tabId: byPoint, action: "left_click", coordinate: map(105, 230) });
    assert.match(textOf(await h.call("read_page", { tabId: byPoint })), /frame clicked/);
  });
});

describe("console and network", () => {
  test("console output from page load is captured and filterable", async () => {
    const tabId = await openTab("/console.html");
    await eventually(async () => {
      const all = textOf(await h.call("read_console_messages", { tabId }));
      assert.match(all, /\[LOG\] \(http:[^)]+\) page loaded 42/);
      assert.match(all, /\[LOG\] .*complex/);
      assert.match(all, /\[ERROR\] .*Error: boom on load/);
      assert.match(all, /\[EXCEPTION\] .*async explosion/);
    });
    assert.doesNotMatch(textOf(await h.call("read_console_messages", { tabId, onlyErrors: true })), /page loaded/);
    const filtered = textOf(await h.call("read_console_messages", { tabId, pattern: "boom" }));
    assert.match(filtered, /boom on load/);
    assert.doesNotMatch(filtered, /page loaded/);
  });

  test("console errors include a stack trace", async () => {
    const tabId = await openTab("/console.html");
    await eventually(async () => {
      const text = textOf(await h.call("read_console_messages", { tabId, pattern: "boom on load" }));
      assert.match(text, /Error: boom on load\n {4}\S*@http:\/\/127\.0\.0\.1:\d+\/console\.html:\d+:\d+/);
    });
  });

  test("network requests and later console calls are captured with details", async () => {
    const tabId = await openTab("/console.html");
    const button = /button "Log and fetch" \[(ref_\d+)\]/.exec(textOf(await h.call("read_page", { tabId })))[1];
    await h.call("computer", { tabId, action: "left_click", ref: button });
    await eventually(async () => assert.match(textOf(await h.call("read_network_requests", { tabId, urlPattern: "/api/" })), /url: http:\/\/127\.0\.0\.1:\d+\/api\/ping\n   method: GET\n   statusCode: 200/));
    await eventually(async () => assert.match(textOf(await h.call("read_console_messages", { tabId, pattern: "button warn" })), /\[WARN\] .*button warn \{"n":1\}/));
  });

  test("a tab moved into the session brings none of the console output or requests from before", async () => {
    const { windowId } = JSON.parse(textOf(await h.call("tabs_context", {})).split("\n")[0]);
    const { context: outside } = await h.bidi.send("browsingContext.create", { type: "window" });
    const { context: addon } = await h.bidi.send("browsingContext.create", { type: "window" });
    try {
      await h.bidi.send("browsingContext.navigate", { context: outside, url: `${h.fixtures.a}/console.html?outside`, wait: "complete" });
      const [x, y] = await h.bidi.centerOf(outside, await h.bidi.locate(outside, "button"));
      await h.bidi.click(outside, x, y);
      await new Promise((resolve) => setTimeout(resolve, 500));
      // Moved the way the user would drag it, by the add-on's own page, which can.
      await h.bidi.send("browsingContext.navigate", { context: addon, url: h.bidi.addonPage(PANEL_PAGE), wait: "complete" });
      const moved = await h.bidi.send("script.evaluate", {
        expression: `browser.tabs.query({}).then(async (tabs) => { const tab = tabs.find((t) => t.url.includes("console.html?outside")); await browser.tabs.move(tab.id, { windowId: ${windowId}, index: -1 }); return tab.id; })`,
        target: { context: addon },
        awaitPromise: true,
      });
      const tabId = moved.result.value;
      // A "Tabs changed" note follows on its own line.
      assert.match(textOf(await h.call("read_console_messages", { tabId })), /^No console messages found\.$/m);
      assert.match(textOf(await h.call("read_network_requests", { tabId })), /^No network requests found\.$/m);
      // From now on the tab is Claude's, and what it does is kept.
      const ref = /- (ref_\d+):/.exec(textOf(await h.call("find", { tabId, query: "Log and fetch button" })))[1];
      await h.call("computer", { tabId, action: "left_click", ref });
      await eventually(async () => assert.match(textOf(await h.call("read_console_messages", { tabId })), /button warn/));
      await eventually(async () => assert.match(textOf(await h.call("read_network_requests", { tabId })), /\/api\/ping/));
      await h.call("tabs_close", { tabId });
    } finally {
      for (const context of [outside, addon]) await h.bidi.send("browsingContext.close", { context }).catch(() => {});
    }
  });

  test("a tab that appears in Claude's window without Claude opening it goes to the user's window, and Claude never sees it", async () => {
    const { windowId, availableTabs } = JSON.parse(textOf(await h.call("tabs_context", {})).split("\n")[0]);
    const claudeTab = availableTabs[0].tabId;
    const { context: addon } = await h.bidi.send("browsingContext.create", { type: "window" });
    const ext = async (expression) => (await h.bidi.send("script.evaluate", { expression, target: { context: addon }, awaitPromise: true })).result.value;
    try {
      await h.bidi.send("browsingContext.navigate", { context: addon, url: h.bidi.addonPage(PANEL_PAGE), wait: "complete" });
      // The user's window is the one they used last.
      const userWindow = await ext(`browser.windows.getCurrent().then((w) => browser.windows.update(w.id, { focused: true })).then((w) => w.id)`);
      // A tab opened in Claude's window by someone other than the background, as Firefox opens a link from another program.
      // It starts loading at once, as such a link does.
      const strayId = await ext(`browser.tabs.create({ windowId: ${windowId}, url: ${JSON.stringify(`${h.fixtures.a}/console.html?stray`)}, active: false }).then((t) => t.id)`);
      await eventually(async () => assert.deepEqual(JSON.parse(await ext(`browser.tabs.get(${strayId}).then((t) => JSON.stringify([t.windowId, t.active]))`)), [userWindow, true]));
      // Claude was never told of it, can't list it and can't use it.
      const next = textOf(await h.call("get_page_text", { tabId: claudeTab }));
      assert.doesNotMatch(next, new RegExp(`Tabs changed.*\\b${strayId}\\b`));
      assert.doesNotMatch(next, /stray/);
      const listed = JSON.parse(textOf(await h.call("tabs_context", {})).split("\n")[0]);
      assert.equal(listed.availableTabs.some((t) => t.tabId === strayId), false);
      assert.match(textOf(await h.call("read_console_messages", { tabId: strayId })), /is not in this session's window/);
      // Dragging it into Claude's window afterwards still hands it over.
      await ext(`browser.tabs.move(${strayId}, { windowId: ${windowId}, index: -1 }).then(() => true)`);
      await eventually(async () => assert.equal(JSON.parse(textOf(await h.call("tabs_context", {})).split("\n")[0]).availableTabs.some((t) => t.tabId === strayId), true));
      // Nothing of what the page did while it was the user's was kept.
      assert.match(textOf(await h.call("read_console_messages", { tabId: strayId })), /^No console messages found\.$/m);
      assert.match(textOf(await h.call("read_network_requests", { tabId: strayId })), /^No network requests found\.$/m);
      await h.call("tabs_close", { tabId: strayId });
    } finally {
      await h.bidi.send("browsingContext.close", { context: addon }).catch(() => {});
    }
  });

  test("a closed tab of Claude's that the user reopens comes back to Claude", async () => {
    const { windowId } = JSON.parse(textOf(await h.call("tabs_context", {})).split("\n")[0]);
    const tabId = await openTab("/basic.html?reopen");
    await h.call("tabs_close", { tabId });
    const { context: addon } = await h.bidi.send("browsingContext.create", { type: "window" });
    const ext = async (expression) => (await h.bidi.send("script.evaluate", { expression, target: { context: addon }, awaitPromise: true })).result.value;
    try {
      await h.bidi.send("browsingContext.navigate", { context: addon, url: h.bidi.addonPage(PANEL_PAGE), wait: "complete" });
      // As Ctrl+Shift+T would: Firefox reopens the tab in its window, with a new ID and no opener.
      const reopened = await ext(`browser.sessions.getRecentlyClosed().then((list) => list.find((c) => c.tab?.url.includes("basic.html?reopen"))).then((c) => browser.sessions.restore(c.tab.sessionId)).then((s) => s.tab.id)`);
      await eventually(async () => {
        assert.equal(await ext(`browser.tabs.get(${reopened}).then((t) => t.windowId)`), windowId);
        const listed = textOf(await h.call("tabs_context", {}));
        assert.match(listed.split("\n")[0], new RegExp(`"tabId":${reopened},"title":"[^"]*","url":"[^"]*basic\\.html\\?reopen"`));
      });
      assert.match(textOf(await h.call("get_page_text", { tabId: reopened })), /./);
      await h.call("tabs_close", { tabId: reopened });
    } finally {
      await h.bidi.send("browsingContext.close", { context: addon }).catch(() => {});
    }
  });

  test("a tab moved into the session can go back to a data: page, which Claude then can't use", async () => {
    const { windowId } = JSON.parse(textOf(await h.call("tabs_context", {})).split("\n")[0]);
    const { context: outside } = await h.bidi.send("browsingContext.create", { type: "window" });
    const { context: addon } = await h.bidi.send("browsingContext.create", { type: "window" });
    let tabId = null;
    try {
      // A page navigate refuses to open, put in the tab's history by the user.
      await h.bidi.send("browsingContext.navigate", { context: outside, url: "data:text/html,<h1>data heading</h1><p>data secret</p>", wait: "complete" });
      await h.bidi.send("browsingContext.navigate", { context: outside, url: `${h.fixtures.a}/basic.html?history`, wait: "complete" });
      await h.bidi.send("browsingContext.navigate", { context: addon, url: h.bidi.addonPage(PANEL_PAGE), wait: "complete" });
      const moved = await h.bidi.send("script.evaluate", {
        expression: `browser.tabs.query({}).then(async (tabs) => { const tab = tabs.find((t) => t.url.includes("basic.html?history")); await browser.tabs.move(tab.id, { windowId: ${windowId}, index: -1 }); return tab.id; })`,
        target: { context: addon },
        awaitPromise: true,
      });
      tabId = moved.result.value;
      // The address of a data: page is the page itself, so only its scheme is shown, here and in the tab list.
      const back = textOf(await h.call("navigate", { tabId, url: "back" }));
      assert.match(back, /^Navigated to data:… — "\(a page Claude can't use\)"/);
      assert.doesNotMatch(back, /data secret|data heading/);
      const listed = textOf(await h.call("tabs_context", {}));
      assert.match(listed, /"url":"data:…"/);
      assert.doesNotMatch(listed, /data secret|data heading/);
      for (const [tool, args] of [["get_page_text", {}], ["read_page", {}], ["find", { query: "heading" }], ["computer", { action: "screenshot" }], ["read_console_messages", {}]]) {
        const result = await h.call(tool, { tabId, ...args });
        assert.equal(result.isError, true, `${tool}: ${textOf(result)}`);
        assert.match(textOf(result), /its address is data:…, and Claude can use only http and https pages/);
        assert.doesNotMatch(textOf(result), /data secret/);
      }
      assert.match(textOf(await h.call("navigate", { tabId, url: "forward" })), /basic\.html\?history/);
      assert.equal((await h.call("get_page_text", { tabId })).isError, false);
    } finally {
      if (tabId != null) await h.call("tabs_close", { tabId }).catch(() => {});
      for (const context of [outside, addon]) await h.bidi.send("browsingContext.close", { context }).catch(() => {});
    }
  });

  test("console output from a cross-origin frame's first script is kept", async () => {
    const tabId = await openTab(`/frame-early.html?b=${encodeURIComponent(h.fixtures.b)}`);
    try {
      await eventually(async () => assert.match(textOf(await h.call("read_console_messages", { tabId })), /first script ran/));
    } finally {
      await h.call("tabs_close", { tabId });
    }
  });

  test("JSON reads as text in a session tab, while a normal tab keeps Firefox's JSON viewer", async () => {
    const tabId = await openTab("/api/ping?json-in");
    const { context } = await h.bidi.send("browsingContext.create", { type: "window" });
    try {
      assert.equal(textOf(await h.call("get_page_text", { tabId })).split("---\n")[1], '{"pong":true}');
      assert.equal(await h.bidi.evaluate(await h.bidi.contextOf("api/ping?json-in"), "document.contentType"), "text/plain");
      await h.bidi.send("browsingContext.navigate", { context, url: `${h.fixtures.a}/api/ping?json-out`, wait: "complete" });
      assert.equal(await h.bidi.evaluate(context, "document.contentType"), "application/json");
      // JSON Lines: Firefox opens its viewer for these types too, so they get the same change. Each line is a document
      // of its own, so the page reads as text, not as one JSON document.
      for (const type of ["application/x-ndjson", "application/jsonl"]) {
        await h.call("navigate", { tabId, url: `${h.fixtures.a}/api/lines?type=${encodeURIComponent(type)}` });
        assert.equal(textOf(await h.call("get_page_text", { tabId })).split("---\n")[1], '{"n":1}\n{"n":2}', type);
      }
      await h.bidi.send("browsingContext.navigate", { context, url: `${h.fixtures.a}/api/lines?type=application%2Fjsonl`, wait: "complete" });
      assert.equal(await h.bidi.evaluate(context, "document.contentType"), "application/jsonl");
    } finally {
      await h.bidi.send("browsingContext.close", { context }).catch(() => {});
      await h.call("tabs_close", { tabId });
    }
  });

  test("clear empties the console buffer", async () => {
    const tabId = await openTab("/console.html");
    await eventually(async () => assert.match(textOf(await h.call("read_console_messages", { tabId })), /page loaded/));
    assert.match(textOf(await h.call("read_console_messages", { tabId, clear: true })), /page loaded/);
    assert.match(textOf(await h.call("read_console_messages", { tabId, pattern: "page loaded" })), /No console messages found/);
  });
});

describe("file_upload and browser_batch", () => {
  test("file_upload puts local files into a file input", async () => {
    const tabId = await openTab("/upload.html");
    const ref = /button "Attachment" \[(ref_\d+)\]/.exec(textOf(await h.call("read_page", { tabId })))[1];
    const sample = fileURLToPath(new URL("./pages/upload-sample.txt", import.meta.url));
    assert.match(textOf(await h.call("file_upload", { tabId, ref, paths: [sample] })), /^Uploaded 1 file\(s\) to ref_\d+: upload-sample\.txt$/);
    assert.match(textOf(await h.call("get_page_text", { tabId })), /upload-sample\.txt 13 text\/plain/);
  });

  test("file_upload refuses a file outside the allowed folders", async () => {
    const tabId = await openTab("/upload.html");
    const ref = /button "Attachment" \[(ref_\d+)\]/.exec(textOf(await h.call("read_page", { tabId })))[1];
    const outside = fileURLToPath(new URL("../../package.json", import.meta.url));
    const r = await h.call("file_upload", { tabId, ref, paths: [outside] });
    assert.equal(r.isError, true);
    assert.match(textOf(r), /is not a file in the folders files can be uploaded from .*, or it does not exist\./);
  });

  test("browser_batch runs steps in order and stops at the first error", async () => {
    const tabId = await openTab("/input.html");
    const result = await h.call("browser_batch", {
      actions: [
        { name: "computer", input: { tabId, action: "screenshot", scale: 0.5 } },
        { name: "navigate", input: { tabId, url: `${h.fixtures.a}/basic.html` } },
        { name: "computer", input: { tabId, action: "left_click", ref: "ref_999999" } },
        { name: "get_page_text", input: { tabId } },
      ],
    });
    assert.equal(result.isError, true);
    const text = textOf(result);
    assert.match(text, /\[0:computer\] Screenshot \d+x\d+ \(jpeg\), scaled/);
    assert.match(text, /\[1:navigate\] Navigated to/);
    assert.match(text, /\[2:computer\] Element ref_999999 not found/);
    assert.doesNotMatch(text, /\[3:/);
    assert.equal(imagesOf(result).length, 1);
  });
});

describe("session window", () => {
  let tabId;
  const log = async () => textOf(await h.call("read_console_messages", { tabId }));

  before(async () => {
    tabId = await openTab("/session.html");
  });

  test("the session's active tab stays visible", async () => {
    await eventually(async () => assert.match(await log(), /visibility visible/));
    assert.doesNotMatch(await log(), /visibility hidden/);
  });

  test("confirm answers Cancel unless the action says OK, prompt is answered, and both are reported", async () => {
    const confirmed = textOf(await h.call("find", { tabId, query: "Confirm button" }));
    const ref = /- (ref_\d+):/.exec(confirmed)[1];
    const r = textOf(await h.call("computer", { tabId, action: "left_click", ref }));
    assert.match(r, /Dialog: confirm\("Delete this item\?"\) → Cancel\. To answer OK, repeat the action with accept_confirm: true\./);
    await eventually(async () => assert.match(await log(), /confirm returned false/));
    const ok = textOf(await h.call("computer", { tabId, action: "left_click", ref, accept_confirm: true }));
    assert.match(ok, /Dialog: confirm\("Delete this item\?"\) → OK/);
    await eventually(async () => assert.match(await log(), /confirm returned true/));
    // OK was for that one action.
    assert.match(textOf(await h.call("computer", { tabId, action: "left_click", ref })), /→ Cancel/);
    const promptRef = /- (ref_\d+):/.exec(textOf(await h.call("find", { tabId, query: "Prompt button" })))[1];
    assert.match(textOf(await h.call("computer", { tabId, action: "left_click", ref: promptRef })), /Dialog: prompt\("Name\?"\) → "Ada"/);
  });

  test("page beforeunload handlers are suppressed in session tabs", async () => {
    const ref = /- (ref_\d+):/.exec(textOf(await h.call("find", { tabId, query: "Fire beforeunload button" })))[1];
    await h.call("computer", { tabId, action: "left_click", ref });
    const text = await eventually(async () => {
      const current = await log();
      assert.match(current, /fired beforeunload/);
      return current;
    });
    assert.doesNotMatch(text, /page beforeunload ran/);
  });

  test("a confirm in a frame is answered OK when the action says so", async () => {
    const framed = await openTab(`/frames.html?b=${encodeURIComponent(h.fixtures.b)}&confirm`);
    try {
      const tree = textOf(await h.call("read_page", { tabId: framed }));
      const ref = /button "Frame button" \[(f\d+_ref_\d+)\]/.exec(tree)?.[1];
      assert.ok(ref, tree);
      // With "confirm" in its address, the cross-origin frame's button asks confirm().
      const r = textOf(await h.call("computer", { tabId: framed, action: "left_click", ref, accept_confirm: true }));
      assert.match(r, /Dialog: confirm\("Frame confirm\?"\) → OK/);
    } finally {
      await h.call("tabs_close", { tabId: framed });
    }
  });

  test("leaving a page that has a Leave page? check says it was skipped", async () => {
    const page = await openTab("/leave.html");
    try {
      // The page needs the user's interaction before Firefox would ask, so this shows only the report.
      const r = textOf(await h.call("navigate", { tabId: page, url: `${h.fixtures.a}/basic.html?left` }));
      assert.match(r, /Dialog: the page had a "Leave page\?" check, which was skipped/);
      const plain = textOf(await h.call("navigate", { tabId: page, url: `${h.fixtures.a}/basic.html?again` }));
      assert.doesNotMatch(plain, /Leave page/);
    } finally {
      await h.call("tabs_close", { tabId: page });
    }
  });

  test("a page's first script is logged, and console.log and confirm it kept early still reach the add-on", async () => {
    const page = await openTab("/early.html?kept");
    try {
      await eventually(async () => assert.match(textOf(await h.call("read_console_messages", { tabId: page })), /first script ran/));
      const ref = /- (ref_\d+):/.exec(textOf(await h.call("find", { tabId: page, query: "Saved button" })))[1];
      assert.match(textOf(await h.call("computer", { tabId: page, action: "left_click", ref })), /Dialog: confirm\("Saved\?"\) → Cancel/);
      await eventually(async () => assert.match(textOf(await h.call("read_console_messages", { tabId: page })), /saved log called/));
    } finally {
      await h.call("tabs_close", { tabId: page });
    }
  });

  test("Claude's click at the Stop pill's position reaches the page beneath", async () => {
    const probe = /- (ref_\d+):/.exec(textOf(await h.call("find", { tabId, query: "Probe pill button" })))[1];
    await h.call("computer", { tabId, action: "left_click", ref: probe });
    await eventually(async () => assert.match(await log(), /at the pill: claude-firefox-indicator/));
    const shot = textOf(await h.call("computer", { tabId, action: "screenshot" }));
    const [, w, hgt] = /Screenshot (\d+)x(\d+)/.exec(shot).map(Number);
    await h.call("computer", { tabId, action: "left_click", coordinate: [Math.round(w / 2), hgt - 20] });
    await eventually(async () => assert.match(await log(), /bottom clicked/));
  });

  test("stringified arguments are accepted", async () => {
    const r = await h.call("computer", { tabId: String(tabId), action: "screenshot", scale: "0.5" });
    assert.equal(r.isError, false, textOf(r));
  });

  async function clickDownload(query, file) {
    const ref = /- (ref_\d+):/.exec(textOf(await h.call("find", { tabId, query })))[1];
    const started = Date.now();
    const r = await h.call("computer", { tabId, action: "left_click", ref });
    assert.equal(r.isError, false, textOf(r));
    assert.doesNotMatch(textOf(r), /Still loading/);
    assert.ok(Date.now() - started < 5000, `the click took ${Date.now() - started} ms`);
    await eventually(() => assert.ok(fs.existsSync(path.join(h.downloads, file))));
  }

  test("a click on a download link saves the file without waiting for a page load", async () => {
    await clickDownload("Download sample link", "sample.txt");
  });

  test("a click on a link answered with an attachment saves the file without waiting for a page load", async () => {
    await clickDownload("Export CSV link", "export.csv");
  });

  test("pushState and form submissions are reported after the click", async () => {
    const pushRef = /- (ref_\d+):/.exec(textOf(await h.call("find", { tabId, query: "Push state button" })))[1];
    assert.match(textOf(await h.call("computer", { tabId, action: "left_click", ref: pushRef })), /→ URL changed to http:\/\/127\.0\.0\.1:\d+\/session\.html\?pushed/);
    const goRef = /- (ref_\d+):/.exec(textOf(await h.call("find", { tabId, query: "Go to basic button" })))[1];
    assert.match(textOf(await h.call("computer", { tabId, action: "left_click", ref: goRef })), /→ Navigated to http:\/\/127\.0\.0\.1:\d+\/basic\.html\?? — "Basic page"/);
  });
});

describe("trusted input through WebDriver BiDi", () => {
  test("a real click on Stop rejects a running wait and Resume lets calls through", async () => {
    const tabId = await openTab("/session.html?real-click");
    const context = await h.bidi.contextOf("/session.html?real-click");
    const pillButton = (label) => eventually(async () => {
      const button = await h.bidi.locate(context, "button", await h.bidi.shadowRootOf(context, "claude-firefox-indicator"));
      const [x, y, text] = await h.bidi.centerOf(context, button);
      assert.equal(text, label);
      assert.ok(x > 0 && y > 0, "the pill is not showing");
      return [x, y];
    });

    const stop = await pillButton("Stop");
    const waiting = h.call("computer", { tabId, action: "wait", duration: 30 });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const pressed = Date.now();
    await h.bidi.click(context, ...stop);
    const stopped = await waiting;
    assert.equal(stopped.isError, true);
    assert.ok(textOf(stopped).startsWith(STOPPED_MESSAGE), textOf(stopped));
    assert.ok(Date.now() - pressed < 5000, `the wait ended ${Date.now() - pressed} ms after Stop`);
    const refused = await h.call("computer", { tabId, action: "screenshot" });
    assert.equal(refused.isError, true);
    assert.ok(textOf(refused).startsWith(STOPPED_MESSAGE), textOf(refused));

    await h.bidi.click(context, ...(await pillButton("Resume")));
    await eventually(async () => {
      const resumed = await h.call("computer", { tabId, action: "screenshot" });
      assert.equal(resumed.isError, false, textOf(resumed));
    });
    await pillButton("Stop");
  });

  test("pages' own event listeners still work, in a session tab and outside every session", async () => {
    const check = `(() => { let n = 0; window.addEventListener("x", () => { n += 1; }); addEventListener("y", () => { n += 10; }, { once: true });
      const f = () => { n += 100; }; window.addEventListener("z", f); window.removeEventListener("z", f);
      for (const type of ["x", "y", "y", "z"]) dispatchEvent(new Event(type)); return n; })()`;
    const tabId = await openTab("/basic.html?listeners");
    assert.equal(await h.bidi.evaluate(await h.bidi.contextOf("basic.html?listeners"), check), 11);
    await h.call("tabs_close", { tabId });
    const { context } = await h.bidi.send("browsingContext.create", { type: "window" });
    try {
      await h.bidi.send("browsingContext.navigate", { context, url: `${h.fixtures.a}/basic.html?outside`, wait: "complete" });
      assert.equal(await h.bidi.evaluate(context, check), 11);
    } finally {
      await h.bidi.send("browsingContext.close", { context }).catch(() => {});
    }
  });

  test("pages find none of the add-on's marks, in a normal tab or a session tab", async () => {
    const probe = `JSON.stringify({
      markers: ["__claudeFirefoxDialogOriginals" in window, "__claudeFirefoxConsoleOriginals" in console],
      ownAddEventListener: Object.prototype.hasOwnProperty.call(window, "addEventListener"),
      names: [console.log.name, console.error.name, alert.name, confirm.name, prompt.name],
      source: [console.log, alert, confirm, prompt].map((f) => Function.prototype.toString.call(f).replace(/\\s+/g, " ")),
    })`;
    const expected = { markers: [false, false], ownAddEventListener: false, names: ["log", "error", "alert", "confirm", "prompt"], source: ["log", "alert", "confirm", "prompt"].map((n) => `function ${n}() { [native code] }`) };
    const tabId = await openTab("/basic.html?marks-in");
    const { context } = await h.bidi.send("browsingContext.create", { type: "window" });
    try {
      await h.bidi.send("browsingContext.navigate", { context, url: `${h.fixtures.a}/basic.html?marks-outside`, wait: "complete" });
      assert.deepEqual(JSON.parse(await h.bidi.evaluate(context, probe)), expected);
      assert.deepEqual(JSON.parse(await h.bidi.evaluate(await h.bidi.contextOf("basic.html?marks-in"), probe)), expected);
    } finally {
      await h.bidi.send("browsingContext.close", { context }).catch(() => {});
      await h.call("tabs_close", { tabId });
    }
  });

  test("a page's console output still reaches Firefox's own console, in a normal tab and a session tab", async () => {
    await h.bidi.send("session.subscribe", { events: ["log.entryAdded"] });
    const tabId = await openTab("/basic.html?devtools-in");
    const { context } = await h.bidi.send("browsingContext.create", { type: "window" });
    try {
      await h.bidi.send("browsingContext.navigate", { context, url: `${h.fixtures.a}/basic.html?devtools-out`, wait: "complete" });
      for (const [where, ctx] of [["outside", context], ["inside", await h.bidi.contextOf("basic.html?devtools-in")]]) {
        const seen = h.bidi.nextEvent("log.entryAdded", (entry) => entry.text?.includes(`to devtools ${where}`), 5000);
        await h.bidi.evaluate(ctx, `console.log("to devtools ${where}"), 1`);
        await seen;
      }
    } finally {
      await h.bidi.send("browsingContext.close", { context }).catch(() => {});
      await h.call("tabs_close", { tabId });
    }
  });

  test("dialogs in a window outside the session stay native", async () => {
    await h.bidi.send("session.subscribe", { events: ["browsingContext.userPromptOpened"] });
    const { context } = await h.bidi.send("browsingContext.create", { type: "window" });
    try {
      await h.bidi.send("browsingContext.navigate", { context, url: `${h.fixtures.a}/dialog.html`, wait: "complete" });
      const [x, y] = await h.bidi.centerOf(context, await h.bidi.locate(context, "#ask"));
      const opened = h.bidi.nextEvent("browsingContext.userPromptOpened", (prompt) => prompt.context === context);
      const clicking = h.bidi.click(context, x, y);
      const prompt = await opened;
      assert.deepEqual([prompt.type, prompt.message], ["confirm", "Native?"]);
      await h.bidi.send("browsingContext.handleUserPrompt", { context, accept: false });
      await clicking;
      assert.equal(await h.bidi.evaluate(context, "document.title"), "confirm returned false");
    } finally {
      await h.bidi.send("browsingContext.close", { context }).catch(() => {});
    }
  });
});

describe("session approval", () => {
  const SAMPLE = fileURLToPath(new URL("./pages/upload-sample.txt", import.meta.url));
  // Enough arguments for each tool to get past the MCP server's own checks and reach Firefox.
  const ARGS = {
    tabs_context: { createIfEmpty: true },
    tabs_create: {},
    tabs_close: { tabId: 1 },
    navigate: { url: "https://example.com/", tabId: 1 },
    computer: { action: "screenshot", tabId: 1 },
    read_page: { tabId: 1 },
    find: { query: "button", tabId: 1 },
    form_input: { ref: "ref_1", value: "x", tabId: 1 },
    get_page_text: { tabId: 1 },
    read_console_messages: { tabId: 1 },
    read_network_requests: { tabId: 1 },
    resize_window: { width: 800, height: 600, tabId: 1 },
    file_upload: { paths: [SAMPLE], ref: "ref_1", tabId: 1 },
    browser_batch: { actions: [{ name: "read_page", input: { tabId: 1 } }] },
  };
  const promptOpen = async () => (await h.bidi.send("browsingContext.getTree", { maxDepth: 0 })).contexts.some((c) => c.url.includes(APPROVAL_PAGE));

  test("a session that isn't allowed gets an error from every tool, and after Deny it stays refused", async () => {
    assert.deepEqual(Object.keys(ARGS).sort(), TOOLS.map((t) => t.name).sort());
    const other = await h.connect({ approve: false });
    try {
      // tabs_context waits for the answer, so it is started first and checked after Deny; every other tool is refused at once.
      const held = other.call("tabs_context", ARGS.tabs_context);
      for (const [name, args] of Object.entries(ARGS)) {
        if (name === "tabs_context") continue;
        const result = await other.call(name, args);
        assert.equal(result.isError, true, name);
        assert.ok(textOf(result).includes(WAITING_MESSAGE), `${name}: ${textOf(result)}`);
      }
      await h.bidi.answerApproval(false);
      const answered = await held;
      assert.equal(answered.isError, true);
      assert.ok(textOf(answered).includes(DENIED_MESSAGE), `tabs_context held through Deny: ${textOf(answered)}`);
      for (const [name, args] of Object.entries(ARGS)) {
        const result = await other.call(name, args);
        assert.equal(result.isError, true, name);
        assert.ok(textOf(result).includes(DENIED_MESSAGE), `${name}: ${textOf(result)}`);
      }
      assert.equal(await promptOpen(), false);
    } finally {
      await other.close();
    }
  });

  test("closing the approval window without answering denies the session", async () => {
    const other = await h.connect({ approve: false });
    try {
      // A tabs_context waiting for the answer hears that the window was closed.
      const held = other.call("tabs_context", { createIfEmpty: true });
      let context = null;
      await eventually(async () => {
        context = (await h.bidi.send("browsingContext.getTree", { maxDepth: 0 })).contexts.find((c) => c.url.includes(APPROVAL_PAGE))?.context;
        assert.ok(context);
      });
      await h.bidi.send("browsingContext.close", { context });
      assert.match(textOf(await held), /did not allow this session/);
      assert.match(textOf(await other.call("tabs_context", { createIfEmpty: true })), /did not allow this session/);
      // Ctrl+Shift+T can't bring the closed prompt back: it isn't on Firefox's list of closed windows and tabs.
      const { context: addon } = await h.bidi.send("browsingContext.create", { type: "window" });
      try {
        await h.bidi.send("browsingContext.navigate", { context: addon, url: h.bidi.addonPage(PANEL_PAGE), wait: "complete" });
        const closedPrompts = async () => (await h.bidi.send("script.evaluate", {
          expression: `browser.sessions.getRecentlyClosed().then((list) => list.filter((c) => [c.tab, ...(c.window?.tabs ?? [])].some((t) => t?.url?.includes(${JSON.stringify(APPROVAL_PAGE)}))).length)`,
          target: { context: addon },
          awaitPromise: true,
        })).result.value;
        await eventually(async () => assert.equal(await closedPrompts(), 0));
      } finally {
        await h.bidi.send("browsingContext.close", { context: addon }).catch(() => {});
      }
    } finally {
      await other.close();
    }
  });

  test("a scripted click on Allow, even once it is enabled, doesn't allow the session", async () => {
    const other = await h.connect({ approve: false });
    try {
      assert.ok(textOf(await other.call("tabs_create", {})).includes(WAITING_MESSAGE));
      let context = null;
      await eventually(async () => {
        context = (await h.bidi.send("browsingContext.getTree", { maxDepth: 0 })).contexts.find((c) => c.url.includes(APPROVAL_PAGE))?.context;
        assert.ok(context);
        assert.equal(await h.bidi.evaluate(context, `document.getElementById("allow").disabled`), false);
      });
      // The prompt names the session and the current Stop shortcut, and fits its window without scrolling.
      const [text, shortcut, fits] = await h.bidi.evaluate(context, `[document.body.innerText, document.getElementById("shortcut").textContent, document.documentElement.scrollHeight <= innerHeight]`);
      assert.match(text, /Allow Claude · [0-9a-f]{4} to use Firefox\?/);
      assert.match(text, /Make sure you just asked Claude to use this browser\./);
      assert.equal(shortcut, "Alt + Shift + . (Period)");
      assert.equal(fits, true);
      await h.bidi.evaluate(context, `(() => { const allow = document.getElementById("allow"); allow.click(); allow.dispatchEvent(new MouseEvent("click", { bubbles: true })); return true; })()`);
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(await promptOpen(), true);
      assert.ok(textOf(await other.call("tabs_create", {})).includes(WAITING_MESSAGE));
      // A tabs_context started before the real click returns the tabs once Allow is pressed, with no second call.
      const held = other.call("tabs_context", { createIfEmpty: true });
      await h.bidi.answerApproval(true);
      const opened = await held;
      assert.equal(opened.isError, false, textOf(opened));
      assert.ok(JSON.parse(textOf(opened).split("\n")[0]).availableTabs.length >= 1);
    } finally {
      await other.close();
    }
  });

  test("a tabs_context with no answer gives up after 20 s with the waiting message, and the prompt stays open", async () => {
    const other = await h.connect({ approve: false });
    try {
      const started = Date.now();
      const result = await other.call("tabs_context", {});
      const took = Date.now() - started;
      assert.ok(textOf(result).includes(WAITING_MESSAGE), textOf(result));
      assert.ok(took >= 19_000 && took < 29_000, `tabs_context returned after ${took} ms`);
      assert.equal(await promptOpen(), true);
    } finally {
      await other.close();
    }
    // The session's end closes its prompt.
    await eventually(async () => assert.equal(await promptOpen(), false));
  });

  test("an allowed session's calls go through, and its prompt closes", async () => {
    const other = await h.connect();
    const opened = await other.call("tabs_context", { createIfEmpty: true });
    assert.equal(opened.isError, false, textOf(opened));
    await other.close();
    assert.equal(await promptOpen(), false);
  });
});

describe("page text", () => {
  // get_page_text walks the page and reads it block by block, so that it can decide element by element. Apart from what
  // it does on purpose, it must give what one innerText read of the same element gives. So on every fixture, its text
  // with the indentation taken out must equal innerText read with the parts it leaves out hidden for the moment.
  // dialog.html and leave.html raise prompts; reddit.html, amazon.html and shop.html are built for the other changes.
  const PAGES = fs.readdirSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "pages")).filter((name) => name.endsWith(".html") && !["dialog.html", "leave.html", "reddit.html", "amazon.html", "shop.html"].includes(name));
  const SOURCE = `(() => {
    const longest = [...document.querySelectorAll("main, [role=main], article")].reduce((best, el) => (!best || el.innerText.length > best.innerText.length ? el : best), null);
    const source = longest ?? document.body;
    const hidden = longest ? [] : [...source.querySelectorAll("nav, aside, footer, [role=navigation], [role=complementary], [role=contentinfo]")].filter((el) => !el.parentElement.closest("nav, aside, footer, [role=navigation], [role=complementary], [role=contentinfo]"));
    const before = hidden.map((el) => el.style.display);
    for (const el of hidden) el.style.display = "none";
    const text = source.innerText;
    hidden.forEach((el, i) => { el.style.display = before[i]; });
    return text;
  })()`;
  const normalize = (text) => text.replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

  test("the walk gives the same text as one innerText read on every fixture", async () => {
    assert.ok(PAGES.includes("walk.html") && PAGES.length >= 15, PAGES.join(", "));
    const tabId = Number(/Created tab (\d+)/.exec(textOf(await h.call("tabs_create")))[1]);
    for (const page of PAGES) {
      const marker = `walkcheck-${page}`;
      await h.call("navigate", { tabId, url: `${h.fixtures.a}/${page}?${marker}` });
      // Some pages change their text as they run, so the two reads are repeated until they agree.
      await eventually(async () => {
        const result = textOf(await h.call("get_page_text", { tabId }));
        const walked = result.startsWith("No text content found") ? "" : result.split("\n---\n")[1].replace(/\n\nTabs changed: .*$/s, "").replace(/\n\n(Left out, as the page|The page has \d+ frame).*$/s, "").replace(/^ +/gm, "");
        const read = normalize(await h.bidi.evaluate(await h.bidi.contextOf(marker), SOURCE));
        assert.equal(walked, read.length < 10 ? "" : read, page);
      });
    }
    await h.call("tabs_close", { tabId });
  });

  const pageText = async (tabId, args = {}) => textOf(await h.call("get_page_text", { tabId, ...args })).replace(/\n\nTabs changed: .*$/s, "");

  test("an old Reddit thread keeps its nesting, and each comment's row of links is folded", async () => {
    const tabId = await openTab("/reddit.html");
    const text = await pageText(tabId);
    assert.match(text, /^Can everyone see my screen\? Comment number 1, at depth 0\.$/m);
    assert.match(text, /^  I'll keep this short\. Comment number 2, at depth 1\.$/m);
    assert.match(text, /^    Let's take this offline\. Comment number 3, at depth 2\.$/m);
    assert.match(text, /^        We're almost at time\. Comment number 5, at depth 4\.$/m);
    assert.match(text, /^    Let's not boil the ocean\. Comment number 8, at depth 2\.$/m);
    assert.doesNotMatch(text, /permalinkembed/);
    assert.match(text, /^  \[6 links\]$/m);
    assert.match(text, /^\[5 links\]$/m);
    // find and read_page still list the links.
    assert.match(textOf(await h.call("find", { tabId, query: "permalink" })), /link "permalink"/);
    await h.call("tabs_close", { tabId });
  });

  test("a new Reddit thread keeps its nesting: each comment is an open details element with the role article", async () => {
    const tabId = await openTab("/thread.html");
    const text = await pageText(tabId);
    assert.match(text, /^Reply number 1, at depth 0\.$/m);
    assert.match(text, /^  Reply number 2, at depth 1\.$/m);
    assert.match(text, /^    Reply number 3, at depth 2\.$/m);
    assert.match(text, /^  Reply number 4, at depth 1\.$/m);
    assert.match(text, /^Reply number 5, at depth 0\.$/m);
    await h.call("tabs_close", { tabId });
  });

  test("a ref_id reads only that element, and a frame element's ref reads the frame", async () => {
    const tabId = await openTab("/reddit.html");
    const found = textOf(await h.call("find", { tabId, query: "Let's take this offline. Comment number 3" }));
    const ref = /^- (ref_\d+):/m.exec(found)?.[1];
    assert.ok(ref, found);
    const one = await pageText(tabId, { ref_id: ref });
    assert.match(one, /Comment number 3, at depth 2\./);
    assert.doesNotMatch(one, /Comment number [124]\b/);
    const framed = await openTab(`/frames.html?b=${encodeURIComponent(h.fixtures.b)}`);
    const whole = await pageText(framed);
    assert.match(whole, /\n\nThe page has 1 frame, whose text isn't included: read_page lists them, and get_page_text with a frame's ref as ref_id reads one\.$/);
    const frameRef = /iframe "Cross-origin frame" \[(ref_\d+)\]/.exec(textOf(await h.call("read_page", { tabId: framed })))[1];
    const inner = await pageText(framed, { ref_id: frameRef });
    assert.match(inner, /URL: http:\/\/localhost:\d+\/frame-inner\.html/);
    for (const id of [tabId, framed]) await h.call("tabs_close", { tabId: id });
  });

  test("an Amazon-style page without a main element: prices once, no test probes, the surroundings named with refs", async () => {
    const tabId = await openTab("/amazon.html");
    const text = await pageText(tabId);
    assert.doesNotMatch(text, /^Test:/m);
    assert.equal((text.match(/\$11\.37/g) ?? []).length, 1, text);
    // nav and role=navigation are left out; Amazon's filter sidebar and footer are plain divs, so they stay.
    assert.doesNotMatch(text, /Holiday Deals|Skip to Main content/);
    assert.match(text, /^Careers$/m);
    const left = /\n\nLeft out, as the page has no main element: (.*)\. get_page_text with one of these refs as ref_id reads it\.$/.exec(text);
    assert.ok(left, text.slice(-600));
    assert.match(left[1], /^navigation ref_\d+ \(\d+ characters\), navigation ref_\d+ \(\d+ characters\), navigation ref_\d+ \(\d+ characters\)$/);
    const ref = /navigation (ref_\d+)/.exec(left[1])[1];
    assert.match(await pageText(tabId, { ref_id: ref }), /---\nSkip to Main content Filters Keyboard shortcuts$/);
    await h.call("tabs_close", { tabId });
  });

  test("a long JSON document comes back as an outline, json_paths reads parts of it, and max_chars gives the raw text", async () => {
    const tabId = await openTab("/api/feed");
    const outline = await pageText(tabId);
    assert.match(outline, /^Title: [^\n]*\nURL: [^\n]*\/api\/feed\nSource: JSON document, 66,255 characters, outlined\n---\nThis JSON document has 66,255 characters, so it is shown as an outline/);
    for (const line of ["products: array of 20 objects", "products[].handle: string", "products[].variants: array of 4 objects", "products[].variants[].available: boolean", "products[].images[].src: string"]) {
      assert.ok(outline.split("\n").includes(line), `${line}\n${outline}`);
    }
    assert.ok(outline.length < 3000, String(outline.length));
    // The outline's own example works as it stands.
    const example = JSON.parse(/for example (\[.*?\]): keys joined/.exec(outline)[1]);
    assert.match(await pageText(tabId, { json_paths: example }), /---\n\{"products":\[\n\{"id":7000000001111,"title":"Mesh Short 1"\},\n/);
    // The selection the plan measured in the shell, and an id too large for a JavaScript number, digit for digit.
    const chosen = await pageText(tabId, { json_paths: ["products[].handle", "products[].tags", "products[].variants[].available", "products[].id", "nope[]"] });
    assert.match(chosen, /\nSource: JSON document, 66,255 characters, the parts chosen by json_paths\n---\n\{"products":\[\n\{"id":7000000001111,"handle":"mesh-short-1","tags":\["color-1","new","mesh","drop-1"\],"variants":\[\{"available":true\},\{"available":true\},\{"available":false\},\{"available":true\}\]\},\n/);
    assert.ok(chosen.includes(`{"id":${BIG_ID},"handle":"mesh-short-5"`), chosen.slice(0, 1500));
    assert.match(chosen, /\n\]\}\n\nNothing matched "nope\[\]"\. An array needs \[\] or \[3\] after its key; get_page_text without json_paths outlines the keys\.$/);
    assert.ok(chosen.length < 4000, String(chosen.length));
    // The raw text, as before.
    const raw = await pageText(tabId, { max_chars: 200_000 });
    assert.equal(raw.split("\n---\n")[1].length, 66_255);
    assert.equal(JSON.parse(raw.split("\n---\n")[1].replace(BIG_ID, "0")).products.length, 20);
    // Mistakes are named.
    const bad = await h.call("get_page_text", { tabId, json_paths: ["products[.handle"] });
    assert.equal(bad.isError, true);
    assert.match(textOf(bad), /json_paths: "products\[\.handle" is not a path\. Write keys joined by dots/);
    await h.call("navigate", { tabId, url: `${h.fixtures.a}/basic.html` });
    const html = await h.call("get_page_text", { tabId, json_paths: ["a"] });
    assert.equal(html.isError, true);
    assert.match(textOf(html), /json_paths reads parts of a JSON document, and this page is not one\. Leave json_paths out to read its text\./);
    await h.call("tabs_close", { tabId });
  });

  test("a page of images says how many links and images it has", async () => {
    const tabId = await openTab("/shop.html");
    assert.match(await pageText(tabId), /^No text content found\. The page may consist mostly of images, video or canvas\. It has 25 links and 25 images: find or read_page lists them, and a screenshot shows them\.$/);
    await h.call("tabs_close", { tabId });
  });
});

describe("finding things on busy pages", () => {
  // find.html is modelled on an Amazon results page, Google Flights' closed popups and a Shopify product page.
  // The interactive filter lists what is on screen, so the window gets a known size, and the page a moment to lay out.
  before(async () => {
    const tabId = await openTab("/find.html");
    await h.call("resize_window", { tabId, width: 1280, height: 900 });
    await eventually(async () => assert.doesNotMatch(textOf(await h.call("read_page", { tabId, filter: "interactive", max_chars: 100 })), /Viewport: 0x0/));
    await h.call("tabs_close", { tabId });
  });
  test("find puts the shown Done button first and marks the hidden ones, which stay listed", async () => {
    const tabId = await openTab("/find.html");
    const text = textOf(await h.call("find", { tabId, query: "Done button" }));
    const lines = text.split("\n").filter((line) => line.startsWith("- "));
    assert.match(lines[0], /^- ref_\d+: button "Done"$/);
    assert.equal(lines.filter((line) => / \(hidden\)$/.test(line)).length, 3);
    assert.equal(lines.length, 4);
    // The first one is the one that works.
    const ref = /^- (ref_\d+):/.exec(lines[0])[1];
    const shown = textOf(await h.call("read_page", { tabId, filter: "interactive" }));
    assert.match(shown, new RegExp(`button "Done" \\[${ref}\\]`));
    assert.match(text, /Elements marked \(hidden\) aren't shown/);
    await h.call("tabs_close", { tabId });
  });

  test("size and color radios hidden behind their labels are listed and clicked through the label", async () => {
    const tabId = await openTab("/find.html");
    const shown = textOf(await h.call("read_page", { tabId, filter: "interactive" }));
    for (const name of ["Black", "White", "S", "M", "L", "XL"]) assert.match(shown, new RegExp(`radio "${name}" \\[ref_\\d+\\]`), name);
    const hits = textOf(await h.call("find", { tabId, query: "L size" }));
    const ref = /^- (ref_\d+): radio "L"/m.exec(hits)?.[1];
    assert.ok(ref, hits);
    assert.ok(hits.indexOf(`${ref}:`) < hits.indexOf('"Size guide"'), hits);
    await h.call("computer", { tabId, action: "left_click", ref });
    await eventually(async () => assert.match(textOf(await h.call("get_page_text", { tabId })), /Picked size L/));
    const black = /radio "Black" \[(ref_\d+)\]/.exec(shown)[1];
    await h.call("computer", { tabId, action: "left_click", ref: black });
    await eventually(async () => assert.match(textOf(await h.call("get_page_text", { tabId })), /Picked color Black/));
    await h.call("tabs_close", { tabId });
  });

  test("long links are shortened in find and read_page, and read whole through ref_id", async () => {
    const tabId = await openTab("/find.html");
    const hits = textOf(await h.call("find", { tabId, query: "organic cotton t-shirt pack 3" }));
    const [, ref, href] = /^- (ref_\d+): link "Organic cotton crew neck T-shirt, pack 3" href="([^"]+)"$/m.exec(hits);
    assert.equal(href, "https://www.amazon.example/Organic-Cotton-Crew-Neck-T-Shirt-Pack-3/dp/B0C0000003/ref=sr_1_3…");
    assert.match(hits, /Links ending in … are shortened/);
    assert.match(textOf(await h.call("read_page", { tabId })), /href="https:\/\/www\.amazon\.example\/[^"?]+…"/);
    const whole = textOf(await h.call("read_page", { tabId, ref_id: ref }));
    assert.match(whole, /href="https:\/\/www\.amazon\.example\/Organic-Cotton-Crew-Neck-T-Shirt-Pack-3\/dp\/B0C0000003\/ref=sr_1_3\?crid=[^"]+&sr=8-3"/);
    await h.call("tabs_close", { tabId });
  });

  test("scroll returns its screenshot at the scale asked for", async () => {
    const tabId = await openTab("/find.html");
    const size = async (scale) => {
      const result = await h.call("computer", { tabId, action: "scroll", coordinate: [200, 200], scroll_direction: "down", scroll_amount: 1, ...(scale ? { scale } : {}) });
      return /Screenshot (\d+)x(\d+)/.exec(textOf(result)).slice(1).map(Number);
    };
    const [full] = await size();
    const [small] = await size(0.5);
    assert.ok(Math.abs(small - full / 2) <= 2, `${small} vs ${full}`);
    await h.call("tabs_close", { tabId });
  });
});

describe("toolbar panel", () => {
  // The panel's own page, opened in a window outside every session, where WebDriver BiDi can press its buttons. A new tab
  // would open in the window used last, which can be Claude's, and the add-on moves such a tab to the user's window.
  async function openPanel() {
    const { context } = await h.bidi.send("browsingContext.create", { type: "window" });
    await h.bidi.send("browsingContext.navigate", { context, url: h.bidi.addonPage(PANEL_PAGE), wait: "complete" });
    return context;
  }
  // Presses the panel's buttons labelled text, one at a time, until none is left.
  async function pressAll(context, text) {
    const count = () => h.bidi.evaluate(context, `[...document.querySelectorAll("button")].filter((el) => el.textContent === ${JSON.stringify(text)}).length`);
    for (let pressed = 0; pressed < 10; pressed += 1) {
      const left = await count();
      if (left === 0) return pressed;
      const center = await h.bidi.evaluate(context, `(() => { const r = [...document.querySelectorAll("button")].find((el) => el.textContent === ${JSON.stringify(text)}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
      await h.bidi.click(context, center[0], center[1]);
      await eventually(async () => assert.equal(await count(), left - 1));
    }
    throw new Error(`Still finding ${text} buttons`);
  }

  test("Stop all works from a tab outside every session, and a Stop outlives the session's window until Resume", async () => {
    const other = await h.connect();
    const panel = await openPanel();
    try {
      const ctx = JSON.parse(textOf(await other.call("tabs_context", { createIfEmpty: true })));
      const tabId = ctx.availableTabs[0].tabId;
      await other.call("navigate", { tabId, url: `${h.fixtures.a}/basic.html?panel-stop` });
      const sessionTab = await h.bidi.contextOf("basic.html?panel-stop");
      await eventually(async () => assert.equal(await h.bidi.evaluate(panel, `document.querySelectorAll("li").length >= 2`), true));
      // Firefox accepted the Stop shortcut. Pressing it can't be automated: BiDi key presses don't reach Firefox's own shortcuts.
      const commands = await h.bidi.send("script.evaluate", { expression: "browser.commands.getAll().then((all) => JSON.stringify(all))", target: { context: panel }, awaitPromise: true });
      assert.equal(JSON.parse(commands.result.value).find((c) => c.name === "stop-all")?.shortcut, "Alt+Shift+Period");
      // A scripted click is not the user's.
      await h.bidi.evaluate(panel, `(() => { document.getElementById("stop-all").click(); return true; })()`);
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal((await other.call("tabs_context", {})).isError, false);
      const stopAll = await h.bidi.evaluate(panel, `(() => { const r = document.getElementById("stop-all").getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
      await h.bidi.click(panel, stopAll[0], stopAll[1]);
      await eventually(async () => assert.equal(textOf(await other.call("tabs_context", {})), STOPPED_MESSAGE));
      assert.equal(textOf(await h.call("tabs_context", {})), STOPPED_MESSAGE);
      // Closing the session's only tab closes its window; before, that cleared the Stop.
      await h.bidi.send("browsingContext.close", { context: sessionTab });
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(textOf(await other.call("tabs_context", { createIfEmpty: true })), STOPPED_MESSAGE);
      await h.bidi.evaluate(panel, `(() => { for (const b of document.querySelectorAll("button")) if (b.textContent === "Resume") b.click(); return true; })()`);
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(textOf(await other.call("tabs_context", {})), STOPPED_MESSAGE);
      assert.ok((await pressAll(panel, "Resume")) >= 2);
      const reopened = await other.call("tabs_context", { createIfEmpty: true });
      assert.equal(reopened.isError, false, textOf(reopened));
      assert.notEqual(JSON.parse(textOf(reopened)).windowId, ctx.windowId);
      assert.equal((await h.call("tabs_context", {})).isError, false);
    } finally {
      await pressAll(panel, "Resume").catch(() => {});
      await h.bidi.send("browsingContext.close", { context: panel }).catch(() => {});
      await other.close();
    }
  });

  test("a waiting session can be allowed from the panel, which closes its approval window; a scripted click does nothing", async () => {
    const panel = await openPanel();
    const client = await h.connect({ approve: false });
    const promptOpen = async () => (await h.bidi.send("browsingContext.getTree", { maxDepth: 0 })).contexts.some((c) => c.url.includes(APPROVAL_PAGE));
    try {
      assert.match(textOf(await client.call("tabs_create", {})), /waiting for the user/);
      await eventually(async () => assert.equal(await promptOpen(), true));
      await eventually(async () => assert.equal(await h.bidi.evaluate(panel, `!!document.querySelector("button.allow")`), true));
      // The approval window took the focus; the user brings the panel back to the front.
      await h.bidi.send("script.evaluate", { expression: "browser.windows.getCurrent().then((win) => browser.windows.update(win.id, { focused: true })).then(() => true)", target: { context: panel }, awaitPromise: true });
      await eventually(async () => assert.equal(await h.bidi.evaluate(panel, `document.querySelector("button.allow").disabled`), false));
      await h.bidi.evaluate(panel, `(() => { document.querySelector("button.allow").click(); return true; })()`);
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.match(textOf(await client.call("tabs_create", {})), /waiting for the user/);
      // A tabs_context started before the real click returns the tabs once Allow is pressed in the panel.
      const held = client.call("tabs_context", { createIfEmpty: true });
      const center = await h.bidi.evaluate(panel, `(() => { const r = document.querySelector("button.allow").getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
      await h.bidi.click(panel, center[0], center[1]);
      const opened = await held;
      assert.equal(opened.isError, false, textOf(opened));
      await eventually(async () => assert.equal(await promptOpen(), false));
    } finally {
      await client.close();
      await h.bidi.send("browsingContext.close", { context: panel }).catch(() => {});
    }
  });

  test("the toolbar popup itself lists the sessions, ignores a scripted Stop all, and its Site settings link opens the settings page", async () => {
    const panel = await openPanel();
    const views = (expression) => h.bidi.send("script.evaluate", { expression, target: { context: panel }, awaitPromise: true }).then((r) => r.result.value);
    // The add-on's own pages can reach the popup's page; WebDriver BiDi doesn't list it.
    const inPopup = (code) => views(`(async () => { const popup = browser.extension.getViews({ type: "popup" })[0]; if (!popup) return "no popup"; return (${code})(popup); })()`);
    const settingsOpen = async () => (await h.bidi.send("browsingContext.getTree", { maxDepth: 0 })).contexts.filter((c) => c.url.includes(SITES_PAGE)).map((c) => c.context);
    const before = await settingsOpen();
    try {
      assert.equal(await views(`browser.browserAction.openPopup().then(() => "opened")`), "opened");
      await eventually(async () => assert.equal(await inPopup(`(w) => w.document.querySelectorAll("#sessions li").length >= 1`), true));
      await inPopup(`(w) => { w.document.getElementById("stop-all").click(); return true; }`);
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal((await h.call("tabs_context", {})).isError, false);
      assert.equal(await inPopup(`(w) => { w.document.getElementById("settings").click(); return true; }`), true);
      await eventually(async () => assert.equal((await settingsOpen()).length, before.length + 1));
      await eventually(async () => assert.equal(await inPopup(`(w) => w.location.href`), "no popup"));
    } finally {
      for (const context of await settingsOpen()) if (!before.includes(context)) await h.bidi.send("browsingContext.close", { context }).catch(() => {});
      await h.bidi.send("browsingContext.close", { context: panel }).catch(() => {});
    }
  });
});


describe("site list", () => {
  let settings;
  // The fixture server b answers as localhost, and a as 127.0.0.1.
  const blocked = () => h.fixtures.b;
  const sentToB = () => h.fixtures.received().filter((r) => r.startsWith("localhost:"));
  // The settings page's own message, sent with the page's privileges as setup. The test below presses its controls instead.
  const change = async (msg) => {
    const reply = await h.bidi.send("script.evaluate", { expression: `browser.runtime.sendMessage(${JSON.stringify(msg)}).then(JSON.stringify)`, target: { context: settings }, awaitPromise: true });
    return JSON.parse(reply.result.value);
  };
  const setList = async (mode, sites) => {
    const { policy } = await change({ type: "sites.get" });
    for (const site of policy.sites) await change({ type: "sites.remove", site });
    for (const site of sites) await change({ type: "sites.add", site });
    return change({ type: "sites.mode", mode });
  };
  const refOf = async (tabId, query) => /- ((?:f\d+_)?ref_\d+):/.exec(textOf(await h.call("find", { tabId, query })))[1];

  before(async () => {
    // Its own window, outside every session.
    ({ context: settings } = await h.bidi.send("browsingContext.create", { type: "window" }));
    await h.bidi.send("browsingContext.navigate", { context: settings, url: h.bidi.addonPage(SITES_PAGE), wait: "complete" });
  });
  after(async () => {
    await setList("block", []).catch(() => {});
    await h.bidi.send("browsingContext.close", { context: settings }).catch(() => {});
  });

  test("the settings page changes the list only on the user's own clicks and key presses", async () => {
    await setList("block", []);
    const listed = () => h.bidi.evaluate(settings, `[...document.querySelectorAll("#sites li span")].map((el) => el.textContent).join(",")`);
    const stored = async () => (await change({ type: "sites.get" })).policy;
    // Scripted clicks and key presses change nothing.
    await h.bidi.evaluate(settings, `(() => {
      const input = document.getElementById("site");
      input.value = "scripted.test";
      document.getElementById("add-button").click();
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      document.getElementById("add").requestSubmit();
      document.querySelector('input[value="allow"]').click();
      return true;
    })()`);
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(await stored(), { mode: "block", sites: [] });
    // The page redraws the radios from the stored list after a scripted click.
    await eventually(async () => assert.equal(await h.bidi.evaluate(settings, `document.querySelector('input[value="block"]').checked`), true));
    // The user's own typing and Enter add a site.
    await h.bidi.evaluate(settings, `(() => { document.getElementById("site").value = ""; return true; })()`);
    const [ix, iy] = await h.bidi.centerOf(settings, await h.bidi.locate(settings, "#site"));
    await h.bidi.click(settings, ix, iy);
    const keys = [..."https://Mail.Example.test/inbox"].flatMap((value) => [{ type: "keyDown", value }, { type: "keyUp", value }]);
    await h.bidi.send("input.performActions", { context: settings, actions: [{ type: "key", id: "keyboard", actions: [...keys, { type: "keyDown", value: "\uE007" }, { type: "keyUp", value: "\uE007" }] }] });
    await eventually(async () => assert.equal(await listed(), "mail.example.test"));
    assert.equal(await h.bidi.evaluate(settings, `document.getElementById("site").value`), "");
    // A click on Allow only, then on Remove, with an empty list warned about.
    // The page redraws the list from the reply to that click; the Remove button to click is the new one.
    await h.bidi.evaluate(settings, `(() => { document.querySelector("#sites li").dataset.before = "1"; return true; })()`);
    const [ax, ay] = await h.bidi.centerOf(settings, await h.bidi.locate(settings, 'input[value="allow"]'));
    await h.bidi.click(settings, ax, ay);
    await eventually(async () => assert.equal((await stored()).mode, "allow"));
    await eventually(async () => assert.equal(await h.bidi.evaluate(settings, `document.querySelectorAll("#sites li").length === 1 && !document.querySelector("#sites li[data-before]")`), true));
    const [rx, ry] = await h.bidi.centerOf(settings, await h.bidi.locate(settings, "#sites button"));
    await h.bidi.click(settings, rx, ry);
    await eventually(async () => assert.deepEqual(await stored(), { mode: "allow", sites: [] }));
    assert.equal(await h.bidi.evaluate(settings, `!document.getElementById("warning").hidden`), true);
    await setList("block", []);
  });

  test("Claude can't load a listed site by navigate, link, redirect, new tab, popup or frame, and no request reaches it", async () => {
    await setList("block", ["localhost"]);
    const before = sentToB().length;
    const routes = `/routes.html?to=${encodeURIComponent(`${blocked()}/basic.html?route`)}`;
    const tabId = await openTab(routes);
    try {
      const direct = await h.call("navigate", { tabId, url: `${blocked()}/basic.html?direct` });
      assert.equal(direct.isError, true);
      assert.equal(textOf(direct), "navigate: localhost is on your list of sites Claude may not use, so Firefox did not open it.");
      for (const link of ["Same tab link", "Redirect link"]) {
        const r = textOf(await h.call("computer", { tabId, action: "left_click", ref: await refOf(tabId, link) }));
        assert.match(r, new RegExp(`Tab ${tabId}: a page load was blocked before it was sent: localhost is on your list of sites Claude may not use\\.`), `${link}: ${r}`);
        const ctx = JSON.parse(textOf(await h.call("tabs_context", {})));
        assert.match(ctx.availableTabs.find((t) => t.tabId === tabId).url, /routes\.html/);
      }
      const newTab = textOf(await h.call("computer", { tabId, action: "left_click", ref: await refOf(tabId, "New tab link") }));
      assert.match(newTab, /new-tab link not opened: localhost is on your list of sites Claude may not use/);
      // A popup the page opens on the user's real click joins the session and is filtered like its other tabs.
      const page = await h.bidi.contextOf("routes.html?to=");
      const [px, py] = await h.bidi.centerOf(page, await h.bidi.locate(page, "#popup"));
      const tabsBefore = JSON.parse(textOf(await h.call("tabs_context", {}))).availableTabs.length;
      await h.bidi.click(page, px, py);
      const popup = await eventually(async () => {
        const r = await h.call("tabs_context", {});
        const { availableTabs } = JSON.parse(textOf(r).split("\n")[0]);
        assert.equal(availableTabs.length, tabsBefore + 1);
        return { tab: availableTabs.at(-1), text: textOf(r) };
      });
      assert.equal(popup.tab.url, "about:blank");
      assert.match(popup.text, new RegExp(`Tab ${popup.tab.tabId}: a page load was blocked before it was sent`));
      await h.call("tabs_close", { tabId: popup.tab.tabId });
      // A listed site's frame never loads, so nothing of it reaches the page tree.
      const framed = textOf(await h.call("navigate", { tabId, url: `${h.fixtures.a}/frames.html?b=${encodeURIComponent(blocked())}` }));
      assert.match(framed, new RegExp(`Tab ${tabId}: a frame was blocked before it was sent: localhost is on your list`));
      const tree = await h.call("read_page", { tabId });
      assert.equal(tree.isError, false, textOf(tree));
      assert.doesNotMatch(textOf(tree), /Frame button/);
      // Firefox loads <object> and <embed> documents outside the frame request type.
      const embeds = textOf(await h.call("navigate", { tabId, url: `${h.fixtures.a}/embed.html?to=${encodeURIComponent(`${blocked()}/basic.html`)}` }));
      assert.match(embeds, /was blocked before it was sent: localhost/);
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.deepEqual(sentToB().slice(before), []);
    } finally {
      await h.call("tabs_close", { tabId });
    }
  });

  test("a tab whose page or frame loaded before its site was listed can only be navigated away or closed", async () => {
    await setList("block", []);
    const page = await openTab("/basic.html?listed-later", blocked());
    const framed = await openTab(`/frames.html?b=${encodeURIComponent(blocked())}&listed-later`);
    try {
      assert.match(textOf(await h.call("read_page", { tabId: framed })), /Frame button/);
      await setList("block", ["localhost"]);
      for (const [tabId, reason] of [[page, "localhost is on your list of sites Claude may not use"], [framed, "it holds a frame from a site Claude may not use \\(localhost is on your list of sites Claude may not use\\)"]]) {
        for (const [tool, args] of [["read_page", {}], ["get_page_text", {}], ["find", { query: "button" }], ["computer", { action: "screenshot" }], ["computer", { action: "type", text: "x" }], ["form_input", { ref: "ref_1", value: "x" }]]) {
          const r = await h.call(tool, { tabId, ...args });
          assert.equal(r.isError, true, `${tool} on tab ${tabId}`);
          assert.match(textOf(r), new RegExp(`^${tool}: Claude can't use tab ${tabId}: ${reason}\\. Navigate it to another site or close it\\.$`));
        }
      }
      const listedTab = JSON.parse(textOf(await h.call("tabs_context", {}))).availableTabs.find((t) => t.tabId === page);
      assert.equal(listedTab.title, REFUSED_TITLE);
      const away = await h.call("navigate", { tabId: page, url: `${h.fixtures.a}/basic.html?away` });
      assert.equal(away.isError, false, textOf(away));
      assert.equal((await h.call("read_page", { tabId: page })).isError, false);
      // Firefox can bring the listed page back from its back-forward cache without a request, so no filter sees it;
      // its title stays hidden and the tab is refused again.
      const back = textOf(await h.call("navigate", { tabId: page, url: "back" }));
      assert.match(back, new RegExp(`(Tab ${page}: a page load was blocked before it was sent: localhost|— "${REFUSED_TITLE.replace(/[()]/g, "\\$&")}")`));
      if (!/was blocked/.test(back)) assert.equal((await h.call("read_page", { tabId: page })).isError, true);
      assert.equal((await h.call("tabs_close", { tabId: framed })).isError, false);
    } finally {
      await h.call("tabs_close", { tabId: page }).catch(() => {});
      await h.call("tabs_close", { tabId: framed }).catch(() => {});
      await setList("block", []);
    }
  });

  test("in allow-only mode Claude can use only the listed sites", async () => {
    await setList("allow", ["127.0.0.1"]);
    const tabId = await openTab("/basic.html?allowed");
    try {
      const refused = await h.call("navigate", { tabId, url: `${blocked()}/basic.html?not-listed` });
      assert.equal(textOf(refused), "navigate: localhost is not on your list of sites Claude may use, so Firefox did not open it.");
      assert.equal((await h.call("read_page", { tabId })).isError, false);
    } finally {
      await h.call("tabs_close", { tabId });
      await setList("block", []);
    }
  });
});

describe("human checks", () => {
  const SAMPLE = fileURLToPath(new URL("./pages/upload-sample.txt", import.meta.url));
  const WHOLE = /^(\w+): tab (\d+) shows a check that only the user can pass \(Cloudflare\)\. Claude can't click, type or scroll here, and the user is asked to pass it\. Call computer with action "wait" for up to 30 s; it returns as soon as the check is gone\. After three waits, ask the user\./;
  const INSIDE = (name) => new RegExp(`^(computer|form_input|file_upload): that is inside a human check \\(${name}\\), which only the user can complete\\. The rest of the page still works\\.`);
  const NOTE = (tabId, name) => `Tab ${tabId} has a human check (${name}) that only the user can complete.`;
  const refOf = async (tabId, query) => /- (f?\d*_?ref_\d+):/.exec(textOf(await h.call("find", { tabId, query })))?.[1];
  // A point at the middle of an element of the page, or this far from its top left corner, in the pixels of a fresh
  // screenshot.
  async function pointAt(tabId, pagePart, selector, offset = null) {
    const shot = textOf(await h.call("computer", { tabId, action: "screenshot" }));
    const [, w] = /Screenshot (\d+)x(\d+)/.exec(shot).map(Number);
    const context = await h.bidi.contextOf(pagePart);
    const [x, y, width] = await h.bidi.evaluate(context, `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); const at = ${JSON.stringify(offset)}; return at ? [r.left + at[0], r.top + at[1], innerWidth] : [r.left + r.width / 2, r.top + r.height / 2, innerWidth]; })()`);
    return [Math.round((x * w) / width), Math.round((y * w) / width)];
  }

  // Opens a tab and brings its window to the front. In CI on Windows, a tab opened here after the site-list group had no
  // size (innerWidth 0) and couldn't be captured, which fits a window left behind another.
  async function openShown(path) {
    const tabId = await openTab(path);
    const context = await h.bidi.contextOf(path);
    await h.bidi.send("browsingContext.activate", { context });
    return tabId;
  }

  before(async () => {
    await h.call("tabs_context", { createIfEmpty: true });
  });

  test("a whole-page check refuses every call but reading, waiting and leaving, with the handoff message", async () => {
    const tabId = await openShown("/checks/whole");
    // Every tool the bridge offers is in one of these lists.
    const UNTABBED = ["tabs_context", "tabs_create", "browser_batch"];
    const allowed = {
      read_page: {}, get_page_text: {}, find: { query: "Go" }, read_console_messages: {}, read_network_requests: {},
      "computer screenshot": { action: "screenshot" }, "computer zoom": { action: "zoom", region: [0, 0, 100, 100] }, "computer wait": { action: "wait", duration: 0.5 },
    };
    const go = await refOf(tabId, "Go button");
    const refused = {
      "computer left_click": { action: "left_click", coordinate: [100, 100] }, "computer ref click": { action: "left_click", ref: go }, "computer type": { action: "type", text: "x" },
      "computer key": { action: "key", text: "Tab" }, "computer scroll": { action: "scroll", coordinate: [100, 100], scroll_direction: "down" }, "computer hover": { action: "hover", coordinate: [100, 100] },
      "computer scroll_to": { action: "scroll_to", ref: go }, "computer drag": { action: "left_click_drag", start_coordinate: [10, 10], coordinate: [50, 50] },
      form_input: { ref: go, value: "x" }, file_upload: { paths: [SAMPLE], ref: go }, resize_window: { width: 800, height: 600 },
    };
    const named = new Set([...UNTABBED, "navigate", "tabs_close", ...Object.keys({ ...allowed, ...refused }).map((k) => k.split(" ")[0])]);
    assert.deepEqual(TOOLS.map((t) => t.name).filter((n) => !named.has(n)), []);
    for (const [key, args] of Object.entries(allowed)) {
      const result = await h.call(key.split(" ")[0], { tabId, ...args });
      assert.equal(result.isError, false, `${key}: ${textOf(result)}`);
      assert.doesNotMatch(textOf(result), /can't click, type or scroll here/, key);
    }
    assert.match(textOf(await h.call("get_page_text", { tabId })), /\nTab \d+ shows a check that only the user can pass \(Cloudflare\)\./);
    for (const [key, args] of Object.entries(refused)) {
      const result = await h.call(key.split(" ")[0], { tabId, ...args });
      assert.equal(result.isError, true, key);
      const match = WHOLE.exec(textOf(result));
      assert.ok(match, `${key}: ${textOf(result)}`);
      assert.deepEqual([match[1], Number(match[2])], [key.split(" ")[0], tabId]);
    }
    // A batch stops at its first refused step.
    const batch = textOf(await h.call("browser_batch", { actions: [{ name: "find", input: { tabId, query: "Go" } }, { name: "computer", input: { tabId, action: "left_click", ref: go } }, { name: "get_page_text", input: { tabId } }] }));
    assert.match(batch, /can't click, type or scroll here/);
    assert.doesNotMatch(batch, /Performing security verification/);
    // Nothing reached the page.
    const context = await h.bidi.contextOf("checks/whole");
    assert.equal(await h.bidi.evaluate(context, "document.getElementById('name').value"), "");
    // Leaving works.
    assert.equal((await h.call("navigate", { tabId, url: `${h.fixtures.a}/basic.html` })).isError, false);
    assert.equal((await h.call("tabs_close", { tabId })).isError, false);
  });

  test("wait returns as soon as a whole-page check is gone, and input works again", async () => {
    const tabId = await openShown("/checks/whole?pass=2500");
    const started = Date.now();
    const waited = textOf(await h.call("computer", { tabId, action: "wait", duration: 15 }));
    assert.match(waited, /^The check \(Cloudflare\) is gone after \d+ s; the page can be used again\./);
    assert.ok(Date.now() - started < 8000, String(Date.now() - started));
    const clicked = await h.call("computer", { tabId, action: "left_click", coordinate: [10, 10] });
    assert.equal(clicked.isError, false, textOf(clicked));
    await h.call("tabs_close", { tabId });
  });

  test("with a check inside a page, the form still works, the check refuses input by ref, by point and by focus, and each result says it is there", async () => {
    const tabId = await openShown("/checks.html");
    const page = textOf(await h.call("read_page", { tabId, filter: "interactive" }));
    assert.ok(page.endsWith(NOTE(tabId, "reCAPTCHA")) || page.includes(`\n${NOTE(tabId, "reCAPTCHA")}`), page);
    // The rest of the page is Claude's.
    assert.equal((await h.call("form_input", { tabId, ref: await refOf(tabId, "Name"), value: "Ada" })).isError, false);
    const email = await refOf(tabId, "Email");
    assert.equal((await h.call("computer", { tabId, action: "left_click", ref: email })).isError, false);
    assert.equal((await h.call("computer", { tabId, action: "type", text: "ada@example.test" })).isError, false);
    // By ref: an element inside the check's frame.
    const tick = await refOf(tabId, "I'm not a robot");
    assert.match(tick, /^f\d+_ref_\d+$/);
    for (const [tool, args] of [["computer", { action: "left_click", ref: tick }], ["computer", { action: "scroll_to", ref: tick }], ["form_input", { ref: tick, value: true }], ["file_upload", { ref: tick, paths: [SAMPLE] }]]) {
      const result = await h.call(tool, { tabId, ...args });
      assert.equal(result.isError, true, tool);
      assert.match(textOf(result), INSIDE("reCAPTCHA"));
    }
    // By point: the middle of the check's frame.
    const point = await pointAt(tabId, "checks.html", "#slot iframe");
    for (const action of ["left_click", "hover"]) {
      const result = await h.call("computer", { tabId, action, coordinate: point });
      assert.equal(result.isError, true, action);
      assert.match(textOf(result), INSIDE("reCAPTCHA"));
    }
    // By focus: Tab from the email field moves into the check's frame, and typing that follows it is refused.
    assert.equal((await h.call("computer", { tabId, action: "left_click", ref: email })).isError, false);
    await h.call("computer", { tabId, action: "key", text: "Tab" });
    const typed = await h.call("computer", { tabId, action: "type", text: "robot" });
    assert.equal(typed.isError, true, textOf(typed));
    assert.match(textOf(typed), INSIDE("reCAPTCHA"));
    // The frame element's own ref, in the page: a click on it is the page's, and reaches nothing inside.
    const element = /iframe[^\n]*\[(ref_\d+)\]/.exec(page)?.[1];
    assert.ok(element, page);
    assert.equal((await h.call("computer", { tabId, action: "left_click", ref: element })).isError, false);
    const frame = await h.bidi.contextOf("recaptcha/api2/anchor");
    assert.deepEqual(await h.bidi.evaluate(frame, "[document.getElementById('tick').checked, document.getElementById('word').value, document.getElementById('said').textContent]"), [false, "", ""]);
    // Reading the check is allowed.
    assert.equal((await h.call("read_page", { tabId, ref_id: tick })).isError, false);
    // The form was filled and can be sent.
    const context = await h.bidi.contextOf("checks.html");
    assert.deepEqual(await h.bidi.evaluate(context, "[document.getElementById('name').value, document.getElementById('email').value]"), ["Ada", "ada@example.test"]);
    assert.equal((await h.call("computer", { tabId, action: "left_click", ref: await refOf(tabId, "Place order") })).isError, false);
    assert.equal(await h.bidi.evaluate(context, "document.getElementById('sent').textContent"), "sent");
    await h.call("tabs_close", { tabId });
  });

  test("the reCAPTCHA badge and a challenge frame kept hidden change nothing", async () => {
    for (const kind of ["badge", "hidden"]) {
      const tabId = await openShown(`/checks.html?kind=${kind}`);
      const page = textOf(await h.call("read_page", { tabId }));
      assert.doesNotMatch(page, /human check/, kind);
      if (kind === "badge") {
        const result = await h.call("computer", { tabId, action: "left_click", coordinate: await pointAt(tabId, `checks.html?kind=${kind}`, "iframe") });
        assert.equal(result.isError, false, textOf(result));
      }
      await h.call("tabs_close", { tabId });
    }
  });

  test("Turnstile in a closed shadow root is found and refused by point, and once it has answered it no longer counts", async () => {
    const tabId = await openShown("/checks.html?kind=shadow");
    assert.match(textOf(await h.call("read_page", { tabId, filter: "interactive" })), new RegExp(NOTE(tabId, "Cloudflare Turnstile").replace(/[()]/g, "\\$&")));
    const result = await h.call("computer", { tabId, action: "left_click", coordinate: await pointAt(tabId, "checks.html?kind=shadow", "#slot > div", [150, 32]) });
    assert.equal(result.isError, true, textOf(result));
    assert.match(textOf(result), INSIDE("Cloudflare Turnstile"));
    await h.call("tabs_close", { tabId });
    const answered = await openShown("/checks.html?kind=answered");
    await eventually(async () => assert.doesNotMatch(textOf(await h.call("read_page", { tabId: answered, filter: "interactive" })), /human check/));
    await h.call("tabs_close", { tabId: answered });
  });

  test("after the check has stayed a moment, the pill tells the user the page needs them, and says so no longer once it is gone", async () => {
    const tabId = await openShown("/checks.html?remove=6000");
    const context = await h.bidi.contextOf("checks.html?remove=6000");
    const pill = async () => {
      const box = await h.bidi.locate(context, "div:has(> button)", await h.bidi.shadowRootOf(context, "claude-firefox-indicator"));
      return (await h.bidi.centerOf(context, box))[2];
    };
    assert.match(textOf(await h.call("computer", { tabId, action: "wait", duration: 4 })), /^Waited 4 second\(s\); the check \(reCAPTCHA\) is still there\. It is the user's to complete\.$/);
    assert.match(await pill(), /^This page needs you: finish the check/);
    assert.match(textOf(await h.call("computer", { tabId, action: "wait", duration: 10 })), /is gone after/);
    assert.match(await pill(), /^Claude is using this window/);
    await h.call("tabs_close", { tabId });
  });

  test("wait returns as soon as a check inside a page is gone", async () => {
    const tabId = await openShown("/checks.html?remove=2500");
    const waited = textOf(await h.call("computer", { tabId, action: "wait", duration: 15 }));
    assert.match(waited, /^The check \(reCAPTCHA\) is gone after \d+ s; the page can be used again\./);
    assert.doesNotMatch(textOf(await h.call("read_page", { tabId })), /human check/);
    await h.call("tabs_close", { tabId });
  });
});
