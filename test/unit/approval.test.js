import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { APPROVAL_PAGE, DENIED_MESSAGE, ENDED_MESSAGE, MAX_HELD, MAX_WAITING, TOO_MANY_MESSAGE, WAIT_MS, WAITING_MESSAGE, createApproval } from "../../extension/background/approval.js";

const ORIGIN = "moz-extension://0b0f6d2e-1111-4111-8111-000000000001/";
const PAGE = `${ORIGIN}${APPROVAL_PAGE}`;
const A = "a1b2c3d4-1111-4111-8111-11111111abcd";
const B = "b1b2c3d4-2222-4222-8222-22222222abcd";

function fakeApi() {
  const created = [];
  const removed = [];
  let nextWindow = 100;
  const api = {
    runtime: { id: "addon@test", getURL: (p) => `${ORIGIN}${p}` },
    windows: {
      async create(options) {
        const win = { id: nextWindow, tabs: [{ id: nextWindow + 1 }] };
        nextWindow += 10;
        created.push({ ...options, id: win.id });
        return win;
      },
      async remove(id) { removed.push(id); },
    },
  };
  return { api, created, removed };
}

// The sender Firefox reports for the prompt page in the given prompt window.
const pageIn = (win, extra = {}) => ({ id: "addon@test", url: PAGE, frameId: 0, tab: { id: win.id + 1, windowId: win.id }, ...extra });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a new session's first call is refused and opens one prompt window on the add-on's page", async () => {
  const { api, created } = fakeApi();
  const approval = createApproval({ api });
  assert.throws(() => approval.check(A), { message: WAITING_MESSAGE });
  assert.throws(() => approval.check(A), { message: WAITING_MESSAGE });
  await settle();
  assert.equal(created.length, 1);
  assert.deepEqual([created[0].type, created[0].url], ["popup", PAGE]);
  assert.deepEqual(await approval.query(pageIn(created[0])), { tag: "Claude · a1b2" });
});

test("Allow lets the session's calls through, and the prompt window closes", async () => {
  const { api, created, removed } = fakeApi();
  const approval = createApproval({ api });
  assert.throws(() => approval.check(A));
  await settle();
  assert.equal(await approval.decide(pageIn(created[0]), true), true);
  approval.check(A);
  assert.equal(approval.isAllowed(A), true);
  await settle();
  assert.deepEqual(removed, [created[0].id]);
});

test("Deny refuses every later call of the session, and only an exact true allows", async () => {
  const { api, created } = fakeApi();
  const approval = createApproval({ api });
  assert.throws(() => approval.check(A));
  await settle();
  assert.equal(await approval.decide(pageIn(created[0]), "true"), true);
  assert.throws(() => approval.check(A), { message: DENIED_MESSAGE });
  assert.throws(() => approval.check(A), { message: DENIED_MESSAGE });
  assert.equal(created.length, 1);
});

test("the toolbar panel can answer a waiting session, whose prompt then closes or is never shown", async () => {
  const { api, created, removed } = fakeApi();
  const approval = createApproval({ api });
  assert.throws(() => approval.check(A));
  assert.throws(() => approval.check(B));
  await settle();
  assert.equal(created.length, 1);
  // B is queued behind A's prompt: denying it from the panel means its prompt never opens.
  assert.equal(approval.answer(B, false), true);
  assert.throws(() => approval.check(B), { message: DENIED_MESSAGE });
  // A's prompt is open: allowing it from the panel closes it.
  assert.equal(approval.answer(A, true), true);
  approval.check(A);
  await settle();
  assert.deepEqual(removed, [created[0].id]);
  assert.equal(created.length, 1);
  // Its removal, reported afterwards, doesn't change the answer.
  approval.windowRemoved(created[0].id);
  approval.check(A);
  // Answered sessions, and unknown ones, can't be answered again; only an exact true allows.
  assert.equal(approval.answer(A, false), false);
  assert.equal(approval.answer("unknown", true), false);
  approval.check(A);
  const C = "c1b2c3d4-3333-4333-8333-33333333abcd";
  assert.throws(() => approval.check(C));
  assert.equal(approval.answer(C, "true"), true);
  assert.throws(() => approval.check(C), { message: DENIED_MESSAGE });
});

test("closing the prompt without answering denies the session", async () => {
  const { api, created } = fakeApi();
  const approval = createApproval({ api });
  assert.throws(() => approval.check(A));
  await settle();
  approval.windowRemoved(created[0].id);
  assert.throws(() => approval.check(A), { message: DENIED_MESSAGE });
  approval.windowRemoved(999);
  assert.throws(() => approval.check(A), { message: DENIED_MESSAGE });
});

test("answers count only from the prompt page itself, in the prompt's tab and top frame", async () => {
  const { api, created } = fakeApi();
  const approval = createApproval({ api });
  assert.throws(() => approval.check(A));
  await settle();
  const win = created[0];
  const forged = [
    // A content script in a web page: the add-on's ID, but the page's address.
    { id: "addon@test", url: "https://evil.test/", frameId: 0, tab: { id: win.id + 1 } },
    // The prompt page opened in some other tab.
    pageIn(win, { tab: { id: 555 } }),
    // The prompt page in a frame.
    pageIn(win, { frameId: 3 }),
    // Another of the add-on's pages in the prompt's tab.
    pageIn(win, { url: `${ORIGIN}other.html` }),
    // Another add-on.
    pageIn(win, { id: "other@test" }),
    pageIn(win, { tab: undefined }),
    undefined,
  ];
  for (const sender of forged) {
    assert.equal(await approval.query(sender), null);
    assert.equal(await approval.decide(sender, true), false);
  }
  assert.throws(() => approval.check(A), { message: WAITING_MESSAGE });
  assert.equal(await approval.decide(pageIn(win, { url: `${PAGE}#x` }), true), true);
  approval.check(A);
});

test("prompts are shown one at a time, and at most a few sessions can wait", async () => {
  const { api, created } = fakeApi();
  const approval = createApproval({ api });
  const ids = Array.from({ length: MAX_WAITING }, (_, i) => `${i}0000000-1111-4111-8111-11111111abcd`);
  for (const id of ids) assert.throws(() => approval.check(id), { message: WAITING_MESSAGE });
  assert.throws(() => approval.check(B), { message: TOO_MANY_MESSAGE });
  await settle();
  assert.equal(created.length, 1);
  assert.deepEqual(await approval.query(pageIn(created[0])), { tag: "Claude · 0000" });
  assert.equal(await approval.decide(pageIn(created[0]), false), true);
  await settle();
  assert.equal(created.length, 2);
  assert.deepEqual(await approval.query(pageIn(created[1])), { tag: "Claude · 1000" });
  // The first prompt's page no longer answers anything.
  assert.equal(await approval.decide(pageIn(created[0]), true), false);
  // A slot is free again.
  assert.throws(() => approval.check(B), { message: WAITING_MESSAGE });
});

test("forgetting a session drops its decision and its prompt, so the same ID is asked about again", async () => {
  const { api, created, removed } = fakeApi();
  const approval = createApproval({ api });
  assert.throws(() => approval.check(A));
  await settle();
  await approval.decide(pageIn(created[0]), true);
  approval.forget(A);
  assert.equal(approval.isAllowed(A), false);
  assert.throws(() => approval.check(A), { message: WAITING_MESSAGE });
  await settle();
  assert.equal(created.length, 2);
  approval.forget(A);
  await settle();
  assert.equal(removed.includes(created[1].id), true);
  assert.equal(await approval.decide(pageIn(created[1]), true), false);
});

test("forgetAll drops every decision, for when the native host is replaced", async () => {
  const { api, created } = fakeApi();
  const approval = createApproval({ api });
  assert.throws(() => approval.check(A));
  await settle();
  await approval.decide(pageIn(created[0]), true);
  assert.throws(() => approval.check(B));
  approval.forgetAll();
  assert.equal(approval.isAllowed(A), false);
  assert.throws(() => approval.check(A), { message: WAITING_MESSAGE });
});

test("a prompt window that can't open denies the session and moves on", async () => {
  const { api, created } = fakeApi();
  const create = api.windows.create;
  let fail = true;
  api.windows.create = async (options) => { if (fail) { fail = false; throw new Error("no"); } return create(options); };
  const approval = createApproval({ api });
  assert.throws(() => approval.check(A));
  assert.throws(() => approval.check(B));
  await settle();
  await settle();
  assert.throws(() => approval.check(A), { message: DENIED_MESSAGE });
  assert.deepEqual(await approval.query(pageIn(created[0])), { tag: "Claude · b1b2" });
});

// The wait tests mock setTimeout, so they let promises settle with setImmediate instead.
const flush = () => new Promise((resolve) => setImmediate(resolve));
// Starts a wait and records its outcome once it settles.
function track(approval, sessionId) {
  const tracked = { outcome: null };
  tracked.done = approval.wait(sessionId).then((outcome) => { tracked.outcome = outcome; return outcome; });
  return tracked;
}

test("a wait asks about a new session as check does, and resolves once the user allows in the window", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { api, created } = fakeApi();
  const approval = createApproval({ api });
  const waiting = track(approval, A);
  await flush();
  assert.equal(created.length, 1);
  assert.equal(waiting.outcome, null);
  assert.throws(() => approval.check(A), { message: WAITING_MESSAGE });
  assert.equal(await approval.decide(pageIn(created[0]), true), true);
  assert.equal(await waiting.done, "answered");
  approval.check(A);
  // An answered session's wait resolves at once.
  assert.equal(await approval.wait(A), "answered");
});

test("a wait ends at once on Deny, on closing the window, and on an answer from the toolbar panel", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { api, created } = fakeApi();
  const approval = createApproval({ api });
  const C = "c1b2c3d4-3333-4333-8333-33333333abcd";
  const [a, b, c] = [track(approval, A), track(approval, B), track(approval, C)];
  await flush();
  await approval.decide(pageIn(created[0]), false);
  assert.equal(await a.done, "answered");
  assert.throws(() => approval.check(A, { askNew: false }), { message: DENIED_MESSAGE });
  await flush();
  approval.windowRemoved(created[1].id);
  assert.equal(await b.done, "answered");
  assert.throws(() => approval.check(B), { message: DENIED_MESSAGE });
  // C's prompt is the open one now; the panel allows it.
  assert.equal(approval.answer(C, true), true);
  assert.equal(await c.done, "answered");
  approval.check(C);
});

test("a wait gives up after 20 s, leaving the session waiting and its prompt open", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { api, created, removed } = fakeApi();
  const approval = createApproval({ api });
  const waiting = track(approval, A);
  await flush();
  t.mock.timers.tick(WAIT_MS - 1);
  await flush();
  assert.equal(waiting.outcome, null);
  t.mock.timers.tick(1);
  assert.equal(await waiting.done, "timeout");
  assert.throws(() => approval.check(A, { askNew: false }), { message: WAITING_MESSAGE });
  assert.deepEqual(removed, []);
  // The prompt still answers, and a new wait hears it.
  const again = track(approval, A);
  await approval.decide(pageIn(created[0]), true);
  assert.equal(await again.done, "answered");
  assert.equal(created.length, 1);
});

test("forgetting a session ends its waits as gone, and forgetAll ends every wait", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { api } = fakeApi();
  const approval = createApproval({ api });
  const a = track(approval, A);
  approval.forget(A);
  assert.equal(await a.done, "gone");
  // After a wait, a session the add-on no longer knows isn't asked about again by the call that waited.
  assert.throws(() => approval.check(A, { askNew: false }), { message: ENDED_MESSAGE });
  assert.equal(approval.known().length, 0);
  const [b1, b2, c] = [track(approval, B), track(approval, B), track(approval, A)];
  approval.forgetAll();
  assert.deepEqual(await Promise.all([b1.done, b2.done, c.done]), ["gone", "gone", "gone"]);
  // Nothing fires later.
  t.mock.timers.tick(WAIT_MS);
  await flush();
});

test("at most a few calls of one session wait at once; another is told at once that it is still waiting", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { api, created } = fakeApi();
  const approval = createApproval({ api });
  const waits = Array.from({ length: MAX_HELD }, () => track(approval, A));
  assert.equal(await approval.wait(A), "timeout");
  await flush();
  assert.deepEqual(waits.map((w) => w.outcome), Array(MAX_HELD).fill(null));
  await approval.decide(pageIn(created[0]), true);
  assert.deepEqual(await Promise.all(waits.map((w) => w.done)), Array(MAX_HELD).fill("answered"));
});

test("a wait for a new session is refused when too many sessions are waiting", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { api } = fakeApi();
  const approval = createApproval({ api });
  for (let i = 0; i < MAX_WAITING; i++) track(approval, `${i}0000000-1111-4111-8111-11111111abcd`);
  assert.throws(() => approval.wait(B), { message: TOO_MANY_MESSAGE });
  approval.forgetAll();
});

test("the add-on's pages can't be loaded or framed by web pages", () => {
  const manifest = JSON.parse(fs.readFileSync(new URL("../../extension/manifest.json", import.meta.url), "utf8"));
  assert.equal(manifest.web_accessible_resources, undefined);
  const page = fs.readFileSync(new URL("../../extension/approve/approve.js", import.meta.url), "utf8");
  assert.match(page, /if \(window\.top !== window\) return;/);
  assert.match(page, /if \(!event\.isTrusted/);
});

test("closed prompt windows and tabs are taken off Firefox's reopen list, and nothing else is", async () => {
  const { api } = fakeApi();
  const forgotten = [];
  let changed = null;
  api.sessions = {
    getRecentlyClosed: async () => [
      { window: { sessionId: "w1", tabs: [{ url: PAGE }] } },
      { tab: { sessionId: "t1", windowId: 7, url: `${PAGE}#x` } },
      { window: { sessionId: "w2", tabs: [{ url: "https://example.com/" }] } },
      { tab: { sessionId: "t2", windowId: 7, url: "https://example.com/" } },
    ],
    forgetClosedWindow: async (id) => { forgotten.push(["window", id]); },
    forgetClosedTab: async (windowId, id) => { forgotten.push(["tab", windowId, id]); },
    onChanged: { addListener: (fn) => { changed = fn; } },
  };
  const approval = createApproval({ api });
  approval.install();
  await settle();
  assert.deepEqual(forgotten, [["window", "w1"], ["tab", 7, "t1"]]);
  forgotten.length = 0;
  changed();
  await settle();
  assert.deepEqual(forgotten, [["window", "w1"], ["tab", 7, "t1"]]);
});
