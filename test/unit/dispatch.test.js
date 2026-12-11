import test from "node:test";
import assert from "node:assert/strict";
import { STOPPED_MESSAGE, createControl } from "../../extension/background/control.js";
import { ENDED_MESSAGE, WAITING_MESSAGE, createApproval } from "../../extension/background/approval.js";
import { createDialogLog } from "../../extension/background/dialogs.js";
import { createDispatcher } from "../../extension/background/dispatch.js";
import { createStops } from "../../extension/background/stops.js";
import { fakeStorage } from "./helpers/storage.js";

function setup(tools, ownedTab = async (_sessionId, tabId) => ({ id: tabId, url: "https://example.test/", active: true }), { changes = "" } = {}) {
  const sent = [];
  const closed = [];
  const events = [];
  const activated = [];
  const activity = { start: (id) => events.push(["start", id]), end: (id) => events.push(["end", id]) };
  const dialogs = { take: (tabId, sessionId) => (tabId === 5 && sessionId === "s" ? ['Dialog: alert("Hi") → dismissed'] : []) };
  const sessions = { ownedTab, activate: async (tab) => activated.push(tab.id), tabChanges: async () => changes, close: async (id) => closed.push(id) };
  return { dispatch: createDispatcher({ tools, sessions, activity, control: { run: (_id, fn) => fn(new AbortController().signal), close: async (id) => closed.push(id) }, dialogs, send: (m) => sent.push(m), ownOrigin: OWN, approval: ALLOW_ALL, sites: OPEN_SITES }), sent, closed, events, activated };
}
const OWN = "moz-extension://0b0f6d2e-1111-4111-8111-000000000001/";
const ALLOW_ALL = { check() {}, wait: async () => "answered", isAllowed: () => true, forget() {} };
const OPEN_SITES = { refusalFor: async () => null, take: () => [], forget() {} };
const call = (tool, args = {}, id = "1:1") => ({ type: "call", id, sessionId: "s", tool, args });

test("string results become text content carrying the call id", async () => {
  const { dispatch, sent } = setup({ hello: { tabScoped: false, run: async () => "hi" } });
  await dispatch(call("hello", {}, "2:7"));
  assert.deepEqual(sent, [{ type: "result", id: "2:7", content: [{ type: "text", text: "hi" }], isError: false }]);
});

test("content arrays pass through unchanged", async () => {
  const blocks = [{ type: "text", text: "a" }, { type: "image", data: "AA", mimeType: "image/png" }];
  const { dispatch, sent } = setup({ shot: { tabScoped: false, run: async () => blocks } });
  await dispatch(call("shot"));
  assert.deepEqual(sent[0].content, blocks);
});

test("thrown errors and unknown tools become isError results", async () => {
  const { dispatch, sent } = setup({ boom: { tabScoped: false, run: async () => { throw new Error("kaput"); } } });
  await dispatch(call("boom"));
  await dispatch(call("nope"));
  assert.deepEqual(sent.map((m) => [m.isError, m.content[0].text]), [[true, "kaput"], [true, "Unknown tool: nope"]]);
});

test("tab-scoped tools receive the owned tab and drive the indicator", async () => {
  let seen;
  const { dispatch, events } = setup({ look: { tabScoped: true, run: async (ctx) => { seen = ctx; return "ok"; } } });
  await dispatch(call("look", { tabId: 5 }));
  assert.equal(seen.tab.id, 5);
  assert.equal(seen.sessionId, "s");
  assert.equal(seen.signal.aborted, false);
  assert.deepEqual(events, [["start", 5], ["end", 5]]);
});

test("ownership failures are errors and never start the indicator", async () => {
  const { dispatch, sent, events } = setup({ look: { tabScoped: true, run: async () => "ok" } }, async () => { throw new Error("Tab 9 is not in this session's window. Valid tab IDs: 5"); });
  await dispatch(call("look", { tabId: 9 }));
  assert.equal(sent[0].isError, true);
  assert.match(sent[0].content[0].text, /Valid tab IDs: 5/);
  assert.deepEqual(events, []);
});

test("tab-scoped calls are refused on the add-on's own pages, before the tab is touched", async () => {
  let ran = false;
  const onOwnPage = async (_sessionId, tabId) => ({ id: tabId, url: `${OWN}approve/approve.html`, active: false });
  const { dispatch, sent, events, activated } = setup({ look: { tabScoped: true, run: async () => { ran = true; return "ok"; } } }, onOwnPage);
  await dispatch(call("look", { tabId: 5 }));
  assert.equal(sent[0].isError, true);
  assert.equal(sent[0].content[0].text, "look: tab 5 shows one of this add-on's own pages, which Claude can't use. Use another tab.");
  assert.deepEqual([ran, events, activated], [false, [], []]);
});

test("the dispatcher can't be made without the add-on's own origin", () => {
  assert.throws(() => createDispatcher({ tools: {}, sessions: {}, activity: {}, control: {}, dialogs: {}, send: () => {}, approval: ALLOW_ALL }), /own origin/);
  assert.throws(() => createDispatcher({ tools: {}, sessions: {}, activity: {}, control: {}, dialogs: {}, send: () => {}, ownOrigin: OWN }), /approval/);
  assert.throws(() => createDispatcher({ tools: {}, sessions: {}, activity: {}, control: {}, dialogs: {}, send: () => {}, ownOrigin: OWN, approval: ALLOW_ALL }), /site filter/);
});

test("numeric-string tab IDs are accepted and missing ones rejected", async () => {
  let seenArgs;
  const { dispatch, sent } = setup({ look: { tabScoped: true, run: async ({ args }) => { seenArgs = args; return "ok"; } } });
  await dispatch(call("look", { tabId: "12" }));
  assert.equal(seenArgs.tabId, 12);
  await dispatch(call("look", {}));
  assert.match(sent[1].content[0].text, /tabId must be an integer/);
});

test("calls on one tab run one at a time while other tabs proceed", async () => {
  const log = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const tools = { slow: { tabScoped: true, async run({ args }) { log.push(`start ${args.n}`); if (args.n === 1) await gate; log.push(`end ${args.n}`); return "ok"; } } };
  const { dispatch } = setup(tools);
  const first = dispatch(call("slow", { tabId: 1, n: 1 }, "1:1"));
  const second = dispatch(call("slow", { tabId: 1, n: 2 }, "1:2"));
  await dispatch(call("slow", { tabId: 2, n: 3 }, "1:3"));
  assert.ok(log.includes("start 1") && log.includes("end 3"));
  assert.ok(!log.includes("start 2"));
  release();
  await Promise.all([first, second]);
  assert.ok(log.indexOf("end 1") < log.indexOf("start 2"));
});

test("session_closed is handed to control and sends nothing", async () => {
  const { dispatch, sent, closed } = setup({});
  await dispatch({ type: "session_closed", sessionId: "gone" });
  assert.deepEqual(closed, ["gone"]);
  assert.deepEqual(sent, []);
});

test("the owned tab is made active before the tool runs", async () => {
  let activatedWhenRun;
  const tools = { look: { tabScoped: true, run: async () => { activatedWhenRun = [...activated]; return "ok"; } } };
  const { dispatch, activated } = setup(tools);
  await dispatch(call("look", { tabId: 5 }));
  assert.deepEqual(activatedWhenRun, [5]);
});

test("tab changes are appended to results except tabs_context, which lists every tab", async () => {
  const tools = { look: { tabScoped: false, run: async () => "ok" }, tabs_context: { tabScoped: false, run: async () => "{}" } };
  const { dispatch, sent } = setup(tools, undefined, { changes: "Tabs changed: closed 3" });
  await dispatch(call("look"));
  await dispatch(call("tabs_context"));
  assert.deepEqual(sent[0].content, [{ type: "text", text: "ok" }, { type: "text", text: "Tabs changed: closed 3" }]);
  assert.deepEqual(sent[1].content, [{ type: "text", text: "{}" }]);
});

test("Stop rejects the running and queued calls of the session with one result each", async () => {
  const stopped = new Set();
  const sessions = {
    ownedTab: async (_s, tabId) => ({ id: tabId, url: "https://example.test/", active: true }),
    activate: async () => {},
    tabChanges: async () => "",
    close: async () => {},
    isStopped: async (id) => stopped.has(id),
    setStopped: async (id, value) => { if (value) stopped.add(id); else stopped.delete(id); },
    setStatus: async () => {},
  };
  const control = createControl({ sessions, stops: createStops(fakeStorage()), idleAfterMs: 5 });
  const ran = [];
  const tools = { slow: { tabScoped: true, run: ({ args, signal }) => { ran.push(args.n); return new Promise((resolve) => signal.addEventListener("abort", () => resolve("late"), { once: true })); } } };
  const sent = [];
  const dispatch = createDispatcher({ tools, sessions, activity: { start() {}, end() {} }, control, dialogs: { take: () => [] }, send: (m) => sent.push(m), ownOrigin: OWN, approval: ALLOW_ALL, sites: OPEN_SITES });
  const first = dispatch(call("slow", { tabId: 1, n: 1 }, "1:1"));
  const second = dispatch(call("slow", { tabId: 1, n: 2 }, "1:2"));
  await new Promise((resolve) => setImmediate(resolve));
  await control.stop("s");
  await Promise.all([first, second]);
  assert.deepEqual(sent.map((m) => [m.id, m.isError, m.content[0].text]), [["1:1", true, STOPPED_MESSAGE], ["1:2", true, STOPPED_MESSAGE]]);
  assert.deepEqual(ran, [1]);
  const later = await dispatch(call("slow", { tabId: 1, n: 3 }, "1:3")).then(() => sent.at(-1));
  assert.equal(later.content[0].text, STOPPED_MESSAGE);
});

test("a call that Stop rejected leaves its dialog reports for the next call", async () => {
  const stopped = new Set();
  const sessions = {
    ownedTab: async (_s, tabId) => ({ id: tabId, url: "https://example.test/", active: true }),
    activate: async () => {},
    tabChanges: async () => "",
    isStopped: async (id) => stopped.has(id),
    setStopped: async (id, value) => { if (value) stopped.add(id); else stopped.delete(id); },
    setStatus: async () => {},
  };
  const control = createControl({ sessions, stops: createStops(fakeStorage()), idleAfterMs: 5 });
  const dialogs = createDialogLog();
  const tools = {
    slow: { tabScoped: true, run: ({ signal }) => new Promise((resolve) => signal.addEventListener("abort", () => resolve("late"), { once: true })) },
    look: { tabScoped: true, run: async () => "ok" },
  };
  const sent = [];
  const dispatch = createDispatcher({ tools, sessions, activity: { start() {}, end() {} }, control, dialogs, send: (m) => sent.push(m), ownOrigin: OWN, approval: ALLOW_ALL, sites: OPEN_SITES });
  const running = dispatch(call("slow", { tabId: 1 }, "1:1"));
  await new Promise((resolve) => setImmediate(resolve));
  dialogs.add(1, "s", { kind: "alert", message: "Saved", answer: null });
  await control.stop("s");
  await running;
  await control.resume("s");
  await dispatch(call("look", { tabId: 1 }, "1:2"));
  assert.deepEqual(sent.map((m) => m.content.map((b) => b.text)), [[STOPPED_MESSAGE], ["ok", 'Dialog: alert("Saved") → dismissed']]);
});

test("dialog reports are added only to calls that own the tab", async () => {
  const tools = { look: { tabScoped: true, run: async () => "ok" } };
  const { dispatch, sent } = setup(tools);
  await dispatch(call("look", { tabId: 5 }));
  assert.deepEqual(sent[0].content.map((b) => b.text), ["ok", 'Dialog: alert("Hi") → dismissed']);
  const denied = setup(tools, async () => { throw new Error("Tab 5 is not in this session's window. Valid tab IDs: 1"); });
  await denied.dispatch(call("look", { tabId: 5 }));
  assert.deepEqual(denied.sent[0].content.map((b) => b.text), ["Tab 5 is not in this session's window. Valid tab IDs: 1"]);
});

test("a session that isn't allowed gets the approval error, and nothing of the call runs", async () => {
  const sent = [];
  const touched = [];
  const approval = { check: (id) => { touched.push(`check ${id}`); throw new Error("waiting"); }, isAllowed: () => false, forget() {} };
  const sessions = { tabChanges: async () => { touched.push("tabChanges"); return "Tabs changed: x"; } };
  const control = { run: async () => { touched.push("control.run"); } };
  const tools = { look: { tabScoped: true, run: async () => { touched.push("run"); return "ok"; } }, list: { tabScoped: false, run: async () => { touched.push("run"); return "ok"; } } };
  const dispatch = createDispatcher({ tools, sessions, activity: {}, control, dialogs: {}, send: (m) => sent.push(m), ownOrigin: OWN, approval, sites: OPEN_SITES });
  await dispatch(call("look", { tabId: 5 }));
  await dispatch(call("list"));
  assert.deepEqual(sent.map((m) => [m.isError, m.content.map((c) => c.text)]), [[true, ["waiting"]], [true, ["waiting"]]]);
  assert.deepEqual(touched, ["check s", "check s"]);
});

test("session_closed forgets the approval before anything else is awaited", async () => {
  const log = [];
  let release;
  const control = { close: async () => { log.push("close"); await new Promise((resolve) => { release = resolve; }); }, run: (_id, fn) => fn(new AbortController().signal) };
  const approval = { check: () => { log.push("check"); throw new Error("waiting"); }, isAllowed: () => false, forget: (id) => log.push(`forget ${id}`) };
  const sent = [];
  const dispatch = createDispatcher({ tools: { list: { tabScoped: false, run: async () => "ok" } }, sessions: {}, activity: {}, control, dialogs: {}, send: (m) => sent.push(m), ownOrigin: OWN, approval, sites: OPEN_SITES });
  const closing = dispatch({ type: "session_closed", sessionId: "s" });
  // A call for the same ID that the host sent right after.
  await dispatch(call("list"));
  assert.deepEqual(log, ["forget s", "close", "check"]);
  assert.equal(sent[0].isError, true);
  release();
  await closing;
});

// A real approval gate, whose prompt window opens at once and whose answers come from the toolbar panel.
function gated({ waitMs } = {}) {
  const created = [];
  const api = {
    runtime: { id: "addon@test", getURL: (p) => `${OWN}${p}` },
    windows: { create: async () => { created.push(1); return { id: 100 * created.length, tabs: [{ id: 100 * created.length + 1 }] }; }, remove: async () => {} },
  };
  const approval = createApproval({ api, waitMs });
  const sent = [];
  const ran = [];
  const tools = {
    tabs_context: { tabScoped: false, run: async () => { ran.push("tabs_context"); return '{"availableTabs":[]}'; } },
    tabs_create: { tabScoped: false, run: async () => { ran.push("tabs_create"); return "created"; } },
  };
  const control = { run: (_id, fn) => fn(new AbortController().signal), close: async () => {} };
  const dispatch = createDispatcher({ tools, sessions: { tabChanges: async () => "" }, activity: {}, control, dialogs: {}, send: (m) => sent.push(m), ownOrigin: OWN, approval, sites: OPEN_SITES });
  const reply = (id) => sent.find((m) => m.id === id);
  return { approval, dispatch, sent, ran, created, reply };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("tabs_context waits for the user's Allow and then runs, with no second call; other tools are refused meanwhile", async () => {
  const { approval, dispatch, ran, reply } = gated();
  const held = dispatch(call("tabs_context", {}, "1:1"));
  await tick();
  assert.equal(reply("1:1"), undefined);
  await dispatch(call("tabs_create", {}, "1:2"));
  assert.equal(reply("1:2").isError, true);
  assert.equal(reply("1:2").content[0].text, WAITING_MESSAGE);
  assert.equal(approval.answer("s", true), true);
  await held;
  assert.deepEqual([reply("1:1").isError, reply("1:1").content[0].text], [false, '{"availableTabs":[]}']);
  assert.deepEqual(ran, ["tabs_context"]);
});

test("a held tabs_context gets the denied message when the user denies", async () => {
  const { approval, dispatch, ran, reply } = gated();
  const held = dispatch(call("tabs_context", {}, "1:1"));
  await tick();
  approval.answer("s", false);
  await held;
  assert.equal(reply("1:1").isError, true);
  assert.match(reply("1:1").content[0].text, /did not allow this session/);
  assert.deepEqual(ran, []);
});

test("when the wait runs out, tabs_context gets the waiting message and the session is still asked about", async () => {
  const { approval, dispatch, ran, reply, created } = gated({ waitMs: 20 });
  await dispatch(call("tabs_context", {}, "1:1"));
  assert.equal(reply("1:1").content[0].text, WAITING_MESSAGE);
  assert.deepEqual(approval.known(), [["s", "waiting"]]);
  assert.deepEqual([ran, created.length], [[], 1]);
});

test("a session that ends while its tabs_context waits gets the ended message, and the same ID is asked about again", async () => {
  const { dispatch, ran, reply, created } = gated();
  const held = dispatch(call("tabs_context", {}, "1:1"));
  await tick();
  await dispatch({ type: "session_closed", sessionId: "s" });
  await held;
  assert.equal(reply("1:1").content[0].text, ENDED_MESSAGE);
  await dispatch(call("tabs_create", {}, "1:2"));
  assert.equal(reply("1:2").content[0].text, WAITING_MESSAGE);
  await tick();
  assert.deepEqual([ran, created.length], [[], 2]);
});

test("a tab on a refused site takes only navigate and tabs_close, and the reason reaches Claude", async () => {
  const ran = [];
  const tools = Object.fromEntries(["read_page", "computer", "navigate", "tabs_close"].map((name) => [name, { tabScoped: true, run: async () => { ran.push(name); return "ok"; } }]));
  const sent = [];
  const sites = { refusalFor: async (tab) => (tab.id === 5 ? "bank.test is on your list of sites Claude may not use" : null), take: () => [], forget() {} };
  const sessions = { ownedTab: async (_s, tabId) => ({ id: tabId, url: "https://bank.test/" }), activate: async () => {}, tabChanges: async () => "" };
  const dispatch = createDispatcher({ tools, sessions, activity: { start() {}, end() {} }, control: { run: (_id, fn) => fn(new AbortController().signal) }, dialogs: { take: () => [] }, send: (m) => sent.push(m), ownOrigin: OWN, approval: ALLOW_ALL, sites });
  for (const tool of ["read_page", "computer", "navigate", "tabs_close"]) await dispatch(call(tool, { tabId: 5 }));
  await dispatch(call("read_page", { tabId: 6 }));
  assert.deepEqual(ran, ["navigate", "tabs_close", "read_page"]);
  assert.equal(sent[0].isError, true);
  assert.equal(sent[0].content[0].text, "read_page: Claude can't use tab 5: bank.test is on your list of sites Claude may not use. Navigate it to another site or close it.");
});

test("a tab showing a page that isn't a web page takes only navigate and tabs_close", async () => {
  const ran = [];
  const tools = Object.fromEntries(["read_page", "computer", "read_console_messages", "navigate", "tabs_close"].map((name) => [name, { tabScoped: true, run: async () => { ran.push(name); return "ok"; } }]));
  const sent = [];
  const sites = { refusalFor: async () => null, take: () => [], forget() {} };
  const urls = { 1: "data:text/html,<p>secret</p>", 2: "file:///C:/notes.txt", 3: "view-source:https://example.test/", 4: "about:config", 5: "blob:https://example.test/1", 6: "", 7: "about:blank", 8: "http://example.test/" };
  const sessions = { ownedTab: async (_s, tabId) => ({ id: tabId, url: urls[tabId] }), activate: async () => {}, tabChanges: async () => "" };
  const dispatch = createDispatcher({ tools, sessions, activity: { start() {}, end() {} }, control: { run: (_id, fn) => fn(new AbortController().signal) }, dialogs: { take: () => [] }, send: (m) => sent.push(m), ownOrigin: OWN, approval: ALLOW_ALL, sites });
  for (const tabId of [1, 2, 3, 4, 5, 6]) for (const tool of ["read_page", "computer", "read_console_messages"]) await dispatch(call(tool, { tabId }));
  assert.deepEqual(ran, []);
  assert.ok(sent.every((m) => m.isError));
  assert.equal(sent[0].content[0].text, "read_page: Claude can't use tab 1: its address is data:…, and Claude can use only http and https pages. Navigate it to a web page or close it.");
  assert.match(sent.at(-1).content[0].text, /its address could not be read/);
  for (const tool of ["navigate", "tabs_close"]) await dispatch(call(tool, { tabId: 1 }));
  for (const tabId of [7, 8]) await dispatch(call("read_page", { tabId }));
  assert.deepEqual(ran, ["navigate", "tabs_close", "read_page", "read_page"]);
});

test("blocked loads are reported on the session's next call, once, and dropped when the session ends", async () => {
  const notes = new Map([["s", ["Tab 7: a page load was blocked before it was sent: bank.test is on your list of sites Claude may not use."]], ["gone", ["x"]]]);
  const sites = { refusalFor: async () => null, take: (id) => { const list = notes.get(id) ?? []; notes.delete(id); return list; }, forget: (id) => notes.delete(id) };
  const sent = [];
  const dispatch = createDispatcher({ tools: { tabs_context: { tabScoped: false, run: async () => "{}" } }, sessions: { tabChanges: async () => "" }, activity: {}, control: { run: (_id, fn) => fn(new AbortController().signal), close: async () => {} }, dialogs: {}, send: (m) => sent.push(m), ownOrigin: OWN, approval: ALLOW_ALL, sites });
  await dispatch(call("tabs_context"));
  await dispatch(call("tabs_context"));
  assert.deepEqual(sent.map((m) => m.content.map((b) => b.text)), [["{}", "Tab 7: a page load was blocked before it was sent: bank.test is on your list of sites Claude may not use."], ["{}"]]);
  await dispatch({ type: "session_closed", sessionId: "gone" });
  assert.equal(notes.has("gone"), false);
});

function withChecks(found, tools) {
  const sent = [];
  const noticed = [];
  const checks = { find: async () => found, notice: async (tab, f) => noticed.push([tab.id, f.any]) };
  const sessions = { ownedTab: async (_s, tabId) => ({ id: tabId, url: "https://shop.test/" }), activate: async () => {}, tabChanges: async () => "" };
  const dispatch = createDispatcher({ tools, sessions, activity: { start() {}, end() {} }, control: { run: (_id, fn) => fn(new AbortController().signal), close: async () => {} }, dialogs: { take: () => [] }, send: (m) => sent.push(m), ownOrigin: OWN, approval: ALLOW_ALL, sites: OPEN_SITES, checks });
  return { dispatch, sent, noticed };
}
const ran = (name) => ({ tabScoped: true, run: async ({ checked }) => `${name} ran${checked?.any ? " (check passed in)" : ""}` });

test("a whole-page check refuses every call but reading, waiting and leaving, with the handoff message", async () => {
  const tools = Object.fromEntries(["read_page", "get_page_text", "find", "read_console_messages", "read_network_requests", "navigate", "tabs_close", "form_input", "file_upload", "computer"].map((n) => [n, ran(n)]));
  const { dispatch, sent, noticed } = withChecks({ whole: "Cloudflare", blocked: new Map(), names: [], any: true }, tools);
  for (const tool of ["read_page", "get_page_text", "find", "read_console_messages", "read_network_requests"]) await dispatch(call(tool, { tabId: 12 }));
  assert.ok(sent.every((m) => !m.isError && m.content[1]?.text === "Tab 12 shows a check that only the user can pass (Cloudflare)."), JSON.stringify(sent));
  sent.length = 0;
  for (const action of ["screenshot", "zoom", "wait"]) await dispatch(call("computer", { tabId: 12, action }));
  assert.ok(sent.every((m) => !m.isError), JSON.stringify(sent));
  // A wait reports on the check itself, so it gets no extra line.
  assert.equal(sent[2].content.length, 1);
  sent.length = 0;
  for (const [tool, args] of [["computer", { action: "left_click" }], ["computer", { action: "type" }], ["computer", { action: "key" }], ["computer", { action: "scroll" }], ["computer", { action: "hover" }], ["computer", { action: "left_click_drag" }], ["computer", { action: "scroll_to" }], ["computer", {}], ["form_input", {}], ["file_upload", {}]]) {
    await dispatch(call(tool, { tabId: 12, ...args }));
  }
  assert.ok(sent.every((m) => m.isError), JSON.stringify(sent));
  assert.equal(sent[0].content[0].text, 'computer: tab 12 shows a check that only the user can pass (Cloudflare). Claude can\'t click, type or scroll here, and the user is asked to pass it. Call computer with action "wait" for up to 30 s; it returns as soon as the check is gone. After three waits, ask the user.');
  assert.match(sent[8].content[0].text, /^form_input: tab 12 shows a check/);
  // navigate and tabs_close always pass and aren't checked at all.
  noticed.length = 0;
  sent.length = 0;
  await dispatch(call("navigate", { tabId: 12 }));
  await dispatch(call("tabs_close", { tabId: 12 }));
  assert.deepEqual(sent.map((m) => [m.isError, m.content.length]), [[false, 1], [false, 1]]);
  assert.equal(noticed.length, 0);
});

test("with a check inside the page, form_input and file_upload are refused only for refs inside it, and each result says the check is there", async () => {
  const found = { whole: null, blocked: new Map([[7, "reCAPTCHA"]]), names: ["reCAPTCHA"], any: true };
  const { dispatch, sent } = withChecks(found, { form_input: ran("form_input"), file_upload: ran("file_upload"), read_page: ran("read_page") });
  await dispatch(call("form_input", { tabId: 12, ref: "f7_ref_2", value: "x" }));
  await dispatch(call("file_upload", { tabId: 12, ref: "f7_ref_5" }));
  await dispatch(call("form_input", { tabId: 12, ref: "ref_4", value: "x" }));
  await dispatch(call("read_page", { tabId: 12 }));
  assert.deepEqual(sent.map((m) => m.isError), [true, true, false, false]);
  assert.match(sent[0].content[0].text, /^form_input: that is inside a human check \(reCAPTCHA\), which only the user can complete\. The rest of the page still works\./);
  assert.deepEqual(sent[2].content.map((c) => c.text), ["form_input ran (check passed in)", "Tab 12 has a human check (reCAPTCHA) that only the user can complete."]);
});

test("the line about a check says what is on the tab after the call, which may have left the check behind", async () => {
  const found = [{ whole: null, blocked: new Map([[7, "reCAPTCHA"]]), names: ["reCAPTCHA"], any: true }, { whole: null, blocked: new Map(), names: [], any: false }];
  const sent = [];
  const checks = { find: async () => found.shift(), notice: async () => {} };
  const sessions = { ownedTab: async (_s, tabId) => ({ id: tabId, url: "https://shop.test/" }), activate: async () => {}, tabChanges: async () => "" };
  const dispatch = createDispatcher({ tools: { computer: ran("computer") }, sessions, activity: { start() {}, end() {} }, control: { run: (_id, fn) => fn(new AbortController().signal), close: async () => {} }, dialogs: { take: () => [] }, send: (m) => sent.push(m), ownOrigin: OWN, approval: ALLOW_ALL, sites: OPEN_SITES, checks });
  await dispatch(call("computer", { tabId: 12, action: "left_click", ref: "ref_3" }));
  assert.deepEqual(sent[0].content.map((c) => c.text), ["computer ran (check passed in)"]);
});
